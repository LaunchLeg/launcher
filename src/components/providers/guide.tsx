import {
	RiDownloadLine,
	RiErrorWarningLine,
	RiInformationLine,
	RiListCheck2,
	RiLoginBoxLine,
	RiQuestionLine,
} from "@remixicon/react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { SettingRow, settingsCard } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import type { FirstGuide, Guide } from "#lib/download/guides.js";
import { cancelledError } from "#lib/download/index.js";
import { syncTransferSettings } from "#lib/download/transfer.js";
import {
	getSeedPreferences,
	getSeenGuides,
	getTorrentPreferences,
	setGuideSeen,
	setSeedPreferences,
	setTorrentPreferences,
} from "#lib/settings/preferences.js";

/*
 * Guides: what a way of getting games does, and what it risks. The first
 * torrent, the first download from a site's page and the first Steam sign-in
 * wait until the user went through theirs, as a torrent shows their address to
 * others as soon as it starts. Any guide can be opened again from a GuideButton.
 */

interface GuideManager {
	/**
	 * Shows a guide before the first download of its kind, or the first Steam
	 * sign-in: see ShowGuide. `stop` runs when it is declined, as to cancel the
	 * downloads into the same folder.
	 */
	showGuide: (
		guide: FirstGuide,
		stop: () => void,
		signal?: AbortSignal,
	) => Promise<void>;
	/** Opens a guide to read, with nothing waiting on it. */
	openGuide: (guide: Guide) => void;
	/** Goes up whenever a guide saved torrent settings, to read them again. */
	saves: number;
}

const DIALOG_ID = "guide-dialog";

const POINTS = [
	{ name: "what", icon: RiInformationLine },
	{ name: "how", icon: RiListCheck2 },
	{ name: "risks", icon: RiErrorWarningLine },
] as const;

interface Shown {
	guide: Guide;
	// A download or a sign-in waits for the answer
	asking: boolean;
}

const GuideContext = createContext<GuideManager | undefined>(undefined);

export const GuideProvider = ({ children }: { children: ReactNode }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [shown, setShown] = useState<Shown | null>(null);
	// The torrent settings in the guide, saved once the user goes on
	const [upload, setUpload] = useState(true);
	const [seed, setSeed] = useState(false);
	const [saving, setSaving] = useState(false);
	const [saves, setSaves] = useState(0);
	// The user's answer to the guide something waits for
	const decision = useRef<((goOn: boolean) => void) | null>(null);
	// Gone through since the start, even if that could not be saved
	const seen = useRef(new Set<Guide>());
	// One at a time: a second download finds the first one's answer
	const chain = useRef<Promise<unknown>>(Promise.resolve());

	const askOne = useCallback(
		async (guide: FirstGuide, stop: () => void, signal?: AbortSignal) => {
			if (signal?.aborted) throw cancelledError();
			if (seen.current.has(guide)) return;
			if ((await getSeenGuides().catch((): string[] => [])).includes(guide))
				return;
			if (guide === "torrent") {
				setUpload((await getTorrentPreferences()).upload);
				setSeed((await getSeedPreferences()).enabled);
			}
			if (signal?.aborted) throw cancelledError();
			setShown({ guide, asking: true });
			openDialog(DIALOG_ID);
			const goOn = await new Promise<boolean>((resolve) => {
				decision.current = resolve;
				signal?.addEventListener("abort", () => resolve(false), {
					once: true,
				});
			});
			decision.current = null;
			closeDialog(DIALOG_ID);
			if (signal?.aborted) throw cancelledError();
			if (!goOn) {
				stop();
				throw cancelledError();
			}
			seen.current.add(guide);
			await setGuideSeen(guide).catch((err) =>
				console.warn("Remembering the guide failed:", err),
			);
		},
		[],
	);

	const showGuide = useCallback<GuideManager["showGuide"]>(
		(guide, stop, signal) => {
			const run = chain.current.then(() => askOne(guide, stop, signal));
			chain.current = run.catch(() => {});
			return run;
		},
		[askOne],
	);

	const openGuide = useCallback((guide: Guide) => {
		if (decision.current) return;
		setShown({ guide, asking: false });
		openDialog(DIALOG_ID);
	}, []);

	const goOn = async () => {
		if (shown?.guide === "torrent") {
			setSaving(true);
			try {
				await setTorrentPreferences({ upload });
				await setSeedPreferences({
					...(await getSeedPreferences()),
					enabled: seed,
				});
				// Before the torrent client starts, which reads them then
				await syncTransferSettings();
				setSaves((count) => count + 1);
			} catch (err) {
				// Not started with other settings than the ones picked here
				await showError(err);
				return;
			} finally {
				setSaving(false);
			}
		}
		decision.current?.(true);
	};

	// Closed while something waits: the same as declining. A guide may have
	// opened again before the last one's close is told.
	const onClose = () => {
		const dialog = document.getElementById(DIALOG_ID);
		if ((dialog as HTMLDialogElement | null)?.open) return;
		decision.current?.(false);
		setShown(null);
	};

	return (
		<GuideContext value={{ showGuide, openGuide, saves }}>
			{children}
			<Dialog
				id={DIALOG_ID}
				width="lg"
				title={shown && t(`guides.${shown.guide}.title`)}
				description={shown && t(`guides.${shown.guide}.description`)}
				onClose={onClose}
			>
				{shown && (
					<>
						<div className="flex flex-col gap-3">
							{POINTS.map(({ name, icon: Icon }) => (
								<div
									key={name}
									className={`flex flex-row gap-2.5 rounded-field border px-3 py-2.5 ${
										name === "risks"
											? "border-warning/40 bg-warning/10"
											: "border-line bg-tint-faint"
									}`}
								>
									<Icon
										className={`mt-0.5 size-4 shrink-0 ${name === "risks" ? "text-warning" : "text-fg-subtle"}`}
									/>
									<div className="flex min-w-0 flex-col gap-0.5 text-[13px] leading-5">
										<h3 className="text-fg">
											{t(`guides.${shown.guide}.${name}.title`)}
										</h3>
										<p className="whitespace-pre-line text-fg-muted">
											{t(`guides.${shown.guide}.${name}.text`)}
										</p>
									</div>
								</div>
							))}
						</div>
						{shown.asking && shown.guide === "torrent" && (
							<div className={settingsCard}>
								<SettingRow
									label={t("settings.launcher.torrent.upload.label")}
									hint={t("settings.launcher.torrent.upload.hint")}
									htmlFor="guide-torrent-upload"
								>
									<Switch
										id="guide-torrent-upload"
										checked={upload}
										onCheckedChange={setUpload}
									/>
								</SettingRow>
								<SettingRow
									label={t("settings.launcher.seed.label")}
									hint={t("settings.launcher.seed.hint")}
									htmlFor="guide-seed"
								>
									<Switch
										id="guide-seed"
										checked={seed && upload}
										disabled={!upload}
										onCheckedChange={setSeed}
									/>
								</SettingRow>
							</div>
						)}
						<div className="flex flex-row items-center justify-between gap-3">
							<span className="text-xs text-fg-subtle">
								{shown.asking && t("guides.once")}
							</span>
							<div className="flex shrink-0 flex-row gap-2">
								{shown.asking ? (
									<>
										<Button onClick={() => decision.current?.(false)}>
											{shown.guide === "steam"
												? t("common.cancel")
												: t("version.download.cancel")}
										</Button>
										<Button variant="primary" disabled={saving} onClick={goOn}>
											{shown.guide === "steam" ? (
												<>
													<RiLoginBoxLine />
													{t("guides.go_on_sign_in")}
												</>
											) : (
												<>
													<RiDownloadLine />
													{t("guides.go_on")}
												</>
											)}
										</Button>
									</>
								) : (
									<Button onClick={() => closeDialog(DIALOG_ID)}>
										{t("guides.close")}
									</Button>
								)}
							</div>
						</div>
					</>
				)}
			</Dialog>
		</GuideContext>
	);
};

export const useGuides = () => {
	const context = useContext(GuideContext);
	if (!context)
		throw new LauncherError(
			"errors.guide.manager_not_found",
			"useGuides must be used within GuideProvider",
		);
	return context;
};

/** Opens a guide to read, next to what it is about. */
export const GuideButton = ({
	guide,
	className,
}: {
	guide: Guide;
	className?: string;
}) => {
	const t = useTranslations();
	const { openGuide } = useGuides();
	return (
		<Button
			variant="ghost"
			size="sm"
			className={className}
			title={t(`guides.${guide}.title`)}
			onClick={() => openGuide(guide)}
		>
			<RiQuestionLine />
			{t("guides.open")}
		</Button>
	);
};
