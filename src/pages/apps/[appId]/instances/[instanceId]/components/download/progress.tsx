import {
	RiCloseLine,
	RiPauseLine,
	RiPlayLine,
	RiPulseLine,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { canPause, useQueueState } from "#components/download/state.js";
import { useDownload } from "#components/providers/download.js";
import Button, { buttonClass } from "#components/ui/button.js";
import ProgressFill from "#components/ui/progressFill.js";
import { bytesToSize, percentText, sizeUnits } from "#lib/core/utils.js";
import { waitingText } from "#lib/download/waiting.js";
import {
	activeWork,
	isBusy,
	itemPercent,
	PHASE_KEYS,
	workPercent,
} from "#lib/download/work.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

interface TorrentPeers {
	connected: number;
	seeders: number;
	found: number;
}

interface DownloadProgressProps {
	// What is downloading into the instance, the furthest along first
	downloadStatus: DownloadItem[];
	// The whole queue, for where a queued one stands in it
	downloadState: DownloadItem[];
	installed: boolean;
	// Bytes a second, once known
	transferRate: number | undefined;
	torrentPeers: TorrentPeers | undefined;
	// Cancelling needs the folder the download goes to
	instanceDir: string | undefined;
	// For the full screen view: part of the page and not a card, with what is
	// read and pressed from across a room
	large?: boolean;
	onCancel: () => void;
}

/** The progress card in the instance's dock, while something downloads. */
const DownloadProgress = ({
	downloadStatus,
	downloadState,
	installed,
	transferRate,
	torrentPeers,
	instanceDir,
	large = false,
	onCancel,
}: DownloadProgressProps) => {
	const t = useTranslations();
	const { pause, resume, isPaused } = useDownload();
	const stateText = useQueueState();

	// Progress over everything this instance is downloading
	const activeDownload = downloadStatus[0];
	const totalSize = downloadStatus.reduce((a, c) => a + c.total.size, 0);
	const doneSize = downloadStatus.reduce((a, c) => a + c.progress.size, 0);
	// Unpacking, checking and patching count on their own: they transfer
	// nothing of that
	const work = activeWork(activeDownload);
	const percent = work
		? workPercent(work)
		: totalSize > 0
			? Math.min(100, (doneSize / totalSize) * 100)
			: itemPercent(activeDownload);
	const measured = percent !== undefined && (!!work || totalSize > 0);
	const pending = downloadState.filter(isPending);
	// Why it stands still, if it does
	const held = activeDownload && stateText(activeDownload);
	const paused = !!instanceDir && isPaused(instanceDir);
	const statusLabel = !activeDownload
		? ""
		: held
			? held
			: activeDownload.waitingOn
				? t("version.status.challenge")
				: activeDownload.moveTo &&
						activeDownload.status !== DownloadStatus.Queued
					? t("version.status.moving")
					: activeDownload.copyFrom &&
							activeDownload.status !== DownloadStatus.Queued
						? t("version.status.copying")
						: work
							? t(PHASE_KEYS[work.phase])
							: activeDownload.status === DownloadStatus.Downloading
								? t("version.status.downloading")
								: activeDownload.status === DownloadStatus.Queued
									? t("version.status.queued", {
											position:
												pending.findIndex((i) => i.id === activeDownload.id) +
												1,
											total: pending.length,
										})
									: activeDownload.status === DownloadStatus.Patching
										? t("version.status.patching")
										: installed
											? t("version.status.verifying")
											: t("version.status.preparing");
	const cancelLabel = activeDownload?.moveTo
		? t("move.cancel")
		: activeDownload?.copyFrom
			? t("steam_copy.cancel")
			: t("version.download.cancel");
	const sizeLabel = (bytes: number) =>
		bytes > 0 ? bytesToSize(bytes) : `0 ${sizeUnits()[2]}`;
	// What is done of what: the work's own bytes, or the tasks of a patch,
	// whose bytes say nothing to the player
	const amount = !work
		? totalSize > 0
			? t("version.download.progress", {
					done: sizeLabel(doneSize),
					total: sizeLabel(totalSize),
				})
			: undefined
		: work.phase === "patching"
			? work.step && work.step.count > 1
				? t("version.download.step", {
						step: work.step.index,
						steps: work.step.count,
					})
				: undefined
			: work.total > 0
				? t("version.download.progress", {
						done: sizeLabel(work.done),
						total: sizeLabel(work.total),
					})
				: undefined;
	const remaining = Math.max(0, totalSize - doneSize);
	// Only while bytes are moving, and once the rate settled
	const showRate =
		!work &&
		activeDownload?.status === DownloadStatus.Downloading &&
		!!transferRate &&
		transferRate >= 1024;
	const timeLeft = (seconds: number) => {
		const total = Math.max(1, Math.round(seconds));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const secs = total % 60;
		if (hours) return t("version.download.eta.hours", { hours, minutes });
		if (minutes)
			return t("version.download.eta.minutes", { minutes, seconds: secs });
		return t("version.download.eta.seconds", { seconds: secs });
	};

	const fileText = activeDownload.waitingOn
		? waitingText(t, activeDownload.waitingOn)
		: activeDownload.checkingFile
			? t("version.download.checking", {
					file: activeDownload.workingFile,
				})
			: work?.file || activeDownload.workingFile;
	const bar = (
		<div
			role="progressbar"
			aria-label={statusLabel}
			aria-valuemin={0}
			aria-valuemax={100}
			// No value until the size is known: it is only busy
			aria-valuenow={measured ? Math.round(percent) : undefined}
			aria-valuetext={amount}
			className={`progress-track ${large ? "h-2.5!" : ""}`}
		>
			<ProgressFill
				className="progress-fill"
				percent={percent}
				busy={!held && isBusy(activeDownload)}
			/>
		</div>
	);
	const stats = (
		<>
			{amount && <span>{amount}</span>}
			{showRate && transferRate && (
				<>
					<span>
						{t("version.download.speed", {
							speed: bytesToSize(Math.round(transferRate)),
						})}
					</span>
					{remaining > 0 && (
						<span className="text-fg-soft">
							{timeLeft(remaining / transferRate)}
						</span>
					)}
				</>
			)}
			{torrentPeers && (
				<span
					title={t("version.download.peers_found", {
						found: torrentPeers.found,
					})}
				>
					{t("version.download.peers", {
						connected: torrentPeers.connected,
						seeders: torrentPeers.seeders,
					})}
				</span>
			)}
		</>
	);
	const pausable = !!instanceDir && (paused || canPause(downloadStatus));
	// Patching rewrites game files; it runs to the end
	const cancellable =
		!!instanceDir && activeDownload?.status !== DownloadStatus.Patching;

	if (large)
		return (
			<section
				aria-label={statusLabel}
				className="flex w-full animate-rise-in flex-col gap-4"
			>
				<div className="flex flex-row items-end justify-between gap-6">
					<div className="flex min-w-0 flex-col gap-1">
						<span className="text-2xl font-medium text-fg-strong">
							{statusLabel}
						</span>
						{/* A file's name says little from there, unlike what it waits for */}
						{activeDownload?.waitingOn && (
							<span className="text-lg text-fg-soft">{fileText}</span>
						)}
					</div>
					{measured && (
						<span className="shrink-0 text-4xl leading-none font-semibold text-fg-strong tabular-nums">
							{percentText(percent)}
						</span>
					)}
				</div>
				{bar}
				<div className="flex min-h-7 flex-row flex-wrap gap-x-6 gap-y-1 text-lg text-fg-soft tabular-nums">
					{stats}
				</div>
				<div className="mt-2 flex flex-row flex-wrap gap-4 empty:hidden">
					{pausable && (
						<Button
							variant={paused ? "primary" : "secondary"}
							size="lg"
							className="h-16! px-8! text-xl! [&>svg]:size-6!"
							onClick={() => (paused ? resume : pause)(instanceDir)}
						>
							{paused ? <RiPlayLine /> : <RiPauseLine />}
							{paused ? t("queue.resume") : t("queue.pause")}
						</Button>
					)}
					{cancellable && (
						// Aside, so focus never lands on it by itself
						<Button
							data-aside
							variant="ghost"
							size="lg"
							className="h-16! px-6! text-lg! text-fg!"
							aria-label={cancelLabel}
							onClick={onCancel}
						>
							<RiCloseLine />
							{t("common.cancel")}
						</Button>
					)}
				</div>
			</section>
		);

	return (
		<section
			aria-label={statusLabel}
			className="dock-progress progress-card animate-rise-in"
		>
			{/* Card layout, sizes and colours: --progress-* in app.css */}
			<div className="progress-row flex-row items-baseline gap-3">
				<span className="progress-status shrink-0 leading-5 text-fg">
					{statusLabel}
				</span>
				<span className="progress-file min-w-0 grow truncate font-mono text-[11px] text-fg-faint">
					{fileText}
				</span>
				{measured && (
					<span className="progress-percent shrink-0 text-sm font-medium text-highlight tabular-nums">
						{percentText(percent)}
					</span>
				)}
			</div>
			{bar}
			<div className="progress-row min-h-8 flex-row items-center justify-between gap-4">
				<div className="progress-stats flex min-w-0 flex-row flex-wrap gap-x-4 gap-y-0.5 leading-4 text-fg-subtle tabular-nums [&>span]:whitespace-nowrap">
					{stats}
				</div>
				<div className="progress-actions flex shrink-0 flex-row items-center gap-1.5">
					{/* The whole queue, with speeds and drives */}
					<Link
						to="/settings/downloads"
						className={buttonClass("ghost", "sm", "px-2")}
						title={t("version.download.details")}
						aria-label={t("version.download.details")}
					>
						<RiPulseLine />
					</Link>
					{pausable && (
						<Button
							size="sm"
							onClick={() => (paused ? resume : pause)(instanceDir)}
						>
							{paused ? <RiPlayLine /> : <RiPauseLine />}
							{paused ? t("queue.resume") : t("queue.pause")}
						</Button>
					)}
					{cancellable && (
						<span className="[display:var(--progress-cancel-display)]">
							<Button
								size="sm"
								title={cancelLabel}
								aria-label={cancelLabel}
								onClick={onCancel}
							>
								<RiCloseLine />
								{t("common.cancel")}
							</Button>
						</span>
					)}
				</div>
			</div>
		</section>
	);
};

export type { TorrentPeers };
export default DownloadProgress;
