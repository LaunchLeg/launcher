import { RiFileTextLine, RiLoopRightLine, RiPlayLine } from "@remixicon/react";
import { useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { openLog } from "#components/dialogs/gameLog.js";
import { useDownload } from "#components/providers/download.js";
import { useInstance } from "#components/providers/instance.js";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { noteError } from "#lib/core/recentErrors.js";
import { verifyInstance } from "#lib/instance/actions.js";
import { isSupportedInstance } from "#lib/instance/choices.js";
import { entryVariant } from "#lib/instance/variants.js";
import type { LaunchTarget, StartFailure } from "#lib/launch/instance.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { changedMods, usedMods } from "#lib/mods/worked.js";
import { gameLog } from "#lib/system/logs.js";
import {
	hasModsOn,
	turnAllModsOff,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/allOff.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

const START_FAILED_DIALOG = "start-failed-dialog";

// The last game that failed: it may do so on any page
let failed: StartFailure | undefined;
const listeners = new Set<() => void>();
const publish = (next: StartFailure | undefined) => {
	failed = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Says that a game ended with an error, and what may help. */
const openStartFailed = (failure: StartFailure) => {
	noteError(failure.error);
	publish(failure);
	openDialog(START_FAILED_DIALOG);
};

/**
 * A game that didn't start, or ended with an error: why, the mods that
 * changed since it worked, and what to try. Mounted once, in the app.
 */
const StartFailedDialog = () => {
	const t = useTranslations();
	const { errorText, showError } = useErrors();
	const failure = useSyncExternalStore(subscribe, () => failed);
	const { appId, instanceId } = failure ?? {};
	const { appData, instanceData, entry } = useInstance(appId, instanceId);
	const { getEntry, updateEntry } = useLibrary();
	const { downloadState, enqueue } = useDownload();
	const { backupBefore } = useSaves();
	const { isUnlisted } = useRegistry();
	const { requestLaunch } = useDeepLinks();
	const blockedByRunningGame = useRunningGuard();
	const [busy, setBusy] = useState(false);

	const os = entryVariant(entry);
	const target: LaunchTarget | undefined =
		appId && instanceId && appData && instanceData
			? { appId, instanceId, appData, instanceData }
			: undefined;
	const game = failure?.game ?? "";
	// Its files are on their way already
	const filesBusy = downloadState.some(
		(item) => item.installDir === entry?.installPath && isPending(item),
	);
	const canVerify =
		!!target &&
		!!entry &&
		!entry.own &&
		!isUnlisted(entry.appId, entry.instanceId) &&
		!!os &&
		isSupportedInstance(target.appData, target.instanceData);
	const canTurnOff =
		!!target && !!entry && !!os && hasModsOn(target, entry, os);
	const changes =
		target && entry
			? changedMods(
					entry.workedMods,
					usedMods(target.appData, target.instanceData, entry),
				)
			: undefined;

	const run =
		(
			action: (
				target: LaunchTarget,
				entry: LibraryEntry,
				os: Os,
			) => Promise<void>,
		) =>
		async () => {
			if (!target || !entry || !os) return;
			setBusy(true);
			try {
				const file = instanceExecutable(
					target.appData,
					target.instanceData,
					entry,
					os,
				);
				// Started again meanwhile
				if (
					file &&
					(await blockedByRunningGame(
						entry.appId,
						entry.instanceId,
						entry.installPath,
						file,
					))
				)
					return;
				await action(target, entry, os);
				closeDialog(START_FAILED_DIALOG);
			} catch (err) {
				await showError(err, { params: { game } });
			} finally {
				setBusy(false);
			}
		};

	const verify = run(async (target, entry, os) => {
		await backupBefore(entry, "verify");
		verifyInstance(target, entry, os, { getEntry, updateEntry, enqueue });
		// Where its progress shows
		navigate(`/apps/${target.appId}/instances/${target.instanceId}`);
	});
	const launchWithoutMods = run(async (target, entry, os) => {
		await turnAllModsOff(target, entry, os, {
			getEntry,
			updateEntry,
			enqueue,
		});
		requestLaunch(target.appId, target.instanceId);
	});

	const names = (list: string[]) => ({ names: list.join(", ") });

	return (
		<Dialog
			id={START_FAILED_DIALOG}
			width="md"
			title={t("start_failed.title", { game })}
			description={failure && errorText(failure.error, { params: { game } })}
			dismissible={!busy}
			onClose={() => publish(undefined)}
		>
			{changes && (
				<div className="flex flex-col gap-1 rounded-inset border border-line bg-tint-faint px-3 py-2 text-[13px] leading-5 text-fg-muted">
					<p>{t("start_failed.changed")}</p>
					<ul className="flex list-disc flex-col gap-0.5 ps-4 wrap-anywhere text-fg">
						{changes.added.length > 0 && (
							<li>{t("start_failed.added", names(changes.added))}</li>
						)}
						{changes.updated.length > 0 && (
							<li>{t("start_failed.updated", names(changes.updated))}</li>
						)}
						{changes.removed.length > 0 && (
							<li>{t("start_failed.removed", names(changes.removed))}</li>
						)}
					</ul>
				</div>
			)}
			{canTurnOff && (
				<p className="text-[13px] leading-5 text-fg-subtle">
					{t("start_failed.no_mods_hint")}
				</p>
			)}
			<div className="flex flex-row flex-wrap justify-end gap-2">
				<Button
					onClick={() =>
						appId &&
						instanceId &&
						openLog({ log: gameLog(appId, instanceId), name: game })
					}
				>
					<RiFileTextLine />
					{t("start_failed.log")}
				</Button>
				{canTurnOff && (
					<Button disabled={busy || filesBusy} onClick={launchWithoutMods}>
						<RiPlayLine />
						{t("start_failed.no_mods")}
					</Button>
				)}
				{canVerify && (
					<Button
						variant="primary"
						disabled={busy || filesBusy}
						onClick={verify}
					>
						<RiLoopRightLine />
						{t("settings.instance.verify")}
					</Button>
				)}
			</div>
		</Dialog>
	);
};

export { openStartFailed, StartFailedDialog };
