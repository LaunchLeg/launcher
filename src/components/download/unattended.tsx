import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useRunning } from "#components/providers/running.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { invokeCommand } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { setLimitWhilePlaying } from "#lib/download/transfer.js";
import { notDueYet, setWhenDone, useWhenDone } from "#lib/download/whenDone.js";
import {
	getKeepAwake,
	getWhilePlaying,
	onUnattendedChange,
	type WhilePlayingPreferences,
} from "#lib/settings/preferences.js";
import { watchNetwork } from "#lib/system/network.js";
import { notify } from "#lib/system/notify.js";
import { keepAwake, type PowerAction, powerOff } from "#lib/system/power.js";
import { DownloadStatus, isPending } from "#schema/download.js";

// Without a network, the computer stays awake this long for it to come back:
// one that sat idle for hours would fall asleep at once
const NETWORK_WAIT_MS = 15 * 60_000;
// The next step of an install may be queued a moment after the last one
const SETTLE_MS = 3000;
const COUNTDOWN_MS = 60_000;
// Later than this, the computer slept through the end of the countdown
const TOO_LATE_MS = 5 * 60_000;

const DIALOG_ID = "when-done-dialog";

/**
 * Downloads nobody watches: they wait for the network, keep out of the way
 * of a running game, keep the computer awake, and send it to sleep or shut
 * it down at the end, when the user picked that.
 */
const Unattended = () => {
	const { downloadState, holdOf, setOnline, setPlaying } = useDownload();
	const { playing } = useRunning();
	const { due } = useWhenDone();
	const [whilePlaying, setWhilePlaying] = useState<WhilePlayingPreferences>();
	const [mayKeepAwake, setMayKeepAwake] = useState(false);

	useEffect(() => watchNetwork(setOnline), [setOnline]);

	useEffect(() => {
		let live = true;
		const read = async () => {
			const [playing, awake] = [await getWhilePlaying(), await getKeepAwake()];
			if (!live) return;
			setWhilePlaying(playing);
			setMayKeepAwake(awake);
		};
		const reread = () => {
			read().catch((err) =>
				console.warn("Reading the download settings failed:", err),
			);
		};
		reread();
		const subscribed = onUnattendedChange(reread);
		return () => {
			live = false;
			subscribed.then((stop) => stop()).catch(() => {});
		};
	}, []);

	const pauses = playing && whilePlaying?.action === "pause";
	useEffect(() => setPlaying(pauses), [setPlaying, pauses]);
	const limit =
		playing && whilePlaying?.action === "limit"
			? whilePlaying.limit
			: undefined;
	useEffect(() => {
		setLimitWhilePlaying(limit).catch((err) =>
			console.warn("Limiting the downloads during a game failed:", err),
		);
	}, [limit]);

	const pending = downloadState.filter(isPending);
	const runs = pending.filter((item) => item.status !== DownloadStatus.Queued);
	// What waits for the user in a window goes nowhere without them
	const works = runs.length
		? runs.some((item) => !item.waitingOn)
		: pending.some((item) => !holdOf(item));
	const offline = !works && pending.some((item) => holdOf(item) === "offline");
	// Until the countdown to what the user picked is over, whatever the setting
	const awake = due
		? "works"
		: mayKeepAwake && (works ? "works" : offline && "offline");
	useEffect(() => {
		if (!awake) return;
		const hold = (on: boolean) =>
			keepAwake(on).catch((err) =>
				console.warn("Keeping the computer awake failed:", err),
			);
		hold(true);
		const timer =
			awake === "offline"
				? window.setTimeout(() => hold(false), NETWORK_WAIT_MS)
				: undefined;
		return () => {
			window.clearTimeout(timer);
			hold(false);
		};
	}, [awake]);

	return <WhenDoneDialog busy={pending.length > 0} playing={playing} />;
};

/** Counts down to what the user picked for the end, and does it. */
const WhenDoneDialog = ({
	busy,
	playing,
}: {
	// Something waits or runs in the queue
	busy: boolean;
	playing: boolean;
}) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { action, due } = useWhenDone();
	// What is counted down to, and when it happens
	const [ends, setEnds] = useState<{ action: PowerAction; at: number }>();
	const [now, setNow] = useState(0);

	useEffect(() => {
		if (due && busy) notDueYet();
	}, [due, busy]);

	useEffect(() => {
		if (!due || busy || action === "none") return;
		// Never in the middle of a game, nor hours later once it ends
		if (playing) {
			setWhenDone("none");
			return;
		}
		const timer = window.setTimeout(() => {
			setNow(Date.now());
			setEnds({ action, at: Date.now() + COUNTDOWN_MS });
		}, SETTLE_MS);
		return () => {
			window.clearTimeout(timer);
			setEnds(undefined);
		};
	}, [due, busy, playing, action]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: once for each countdown, with the texts of its start
	useEffect(() => {
		if (!ends) return;
		openDialog(DIALOG_ID);
		// The window may be hidden or behind others
		invokeCommand<void>("restore_main").catch((err) =>
			console.warn("Showing the window failed:", err),
		);
		notify(t(`power.${ends.action}.title`), t("power.notice"));
		const timer = window.setInterval(() => {
			setNow(Date.now());
			if (Date.now() < ends.at) return;
			window.clearInterval(timer);
			setWhenDone("none");
			if (Date.now() > ends.at + TOO_LATE_MS) return;
			powerOff(ends.action).catch((err) => showError(err));
		}, 1000);
		return () => {
			window.clearInterval(timer);
			closeDialog(DIALOG_ID);
		};
	}, [ends]);

	return (
		<Dialog
			id={DIALOG_ID}
			width="sm"
			title={ends && t(`power.${ends.action}.title`)}
			description={
				ends &&
				t(`power.${ends.action}.text`, {
					seconds: Math.max(0, Math.ceil((ends.at - now) / 1000)),
				})
			}
			// Closing it any way is a no
			onClose={() => {
				if (ends) setWhenDone("none");
			}}
		>
			<div className="flex flex-row justify-end">
				<Button variant="primary" onClick={() => closeDialog(DIALOG_ID)}>
					{t("common.cancel")}
				</Button>
			</div>
		</Dialog>
	);
};

export default Unattended;
