import {
	RiGamepadLine,
	RiInboxLine,
	RiPauseLine,
	RiPlayLine,
	RiTimeLine,
	RiWifiOffLine,
} from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import CancelDownloadDialog from "#components/dialogs/cancelDownload.js";
import { canPause } from "#components/download/state.js";
import { useDownload } from "#components/providers/download.js";
import Button from "#components/ui/button.js";
import { closeDialog, openDialog } from "#components/ui/dialog.js";
import { Notice } from "#components/ui/settings.js";
import QueueGroup from "#pages/settings/sections/queue/group.js";
import {
	cancellable,
	type Group,
	useQueueGroups,
} from "#pages/settings/sections/queue/groups.js";
import { useItemTexts } from "#pages/settings/sections/queue/texts.js";
import { DownloadStatus, isPending } from "#schema/download.js";

const HELD_ICONS = {
	hours: RiTimeLine,
	game: RiGamepadLine,
	offline: RiWifiOffLine,
};

/** The download queue: what runs, waits or failed, by game. */
const QueueSection = ({ rates }: { rates: Record<string, number> }) => {
	const t = useTranslations();
	const {
		downloadState,
		isPaused,
		pauseAll,
		resumeAll,
		waitsForHours,
		heldBy,
		downloadNow,
	} = useDownload();

	// What waits or runs, and what failed and waits for the user
	const listed = downloadState.filter((i) => i.status !== DownloadStatus.Done);
	const pending = listed.filter(isPending);
	const anyPaused = pending.some((i) => isPaused(i.installDir));
	const pausable = canPause(pending.filter((i) => !isPaused(i.installDir)));
	const held = heldBy();
	const HeldIcon = held && HELD_ICONS[held];
	const groups = useQueueGroups(listed);
	const texts = useItemTexts(pending);

	// What the Cancel button of a group asks about
	const [cancelTarget, setCancelTarget] = useState<Group | undefined>();
	const targetGroup = groups.find(
		(g) => g.installDir === cancelTarget?.installDir,
	);
	const targetCancellable = !!targetGroup && cancellable(targetGroup);
	useEffect(() => {
		if (cancelTarget && !targetCancellable)
			closeDialog("downloads-cancel-dialog");
	}, [cancelTarget, targetCancellable]);
	const askCancel = (group: Group) => {
		setCancelTarget(group);
		// Rendered with the target set first
		requestAnimationFrame(() => openDialog("downloads-cancel-dialog"));
	};

	return (
		<>
			{targetGroup && (
				<CancelDownloadDialog
					id="downloads-cancel-dialog"
					game={targetGroup.game}
					installDir={targetGroup.installDir}
					onConfirm={() => targetCancellable}
				/>
			)}

			<section className="flex flex-col gap-1.5">
				<div className="flex min-h-7 flex-row items-end justify-between gap-4 px-0.5 pb-0.5">
					<h2 className="type-label text-[13px] text-fg-subtle">
						{t("settings.downloads.queue.title")}
					</h2>
					{listed.length > 0 && (
						<div className="flex flex-row items-center gap-1">
							<span className="pe-1 text-xs text-fg-faint tabular-nums">
								{t("settings.downloads.queue.count", { count: listed.length })}
							</span>
							{pausable && (
								<Button variant="ghost" size="sm" onClick={pauseAll}>
									<RiPauseLine />
									{t("queue.pause_all")}
								</Button>
							)}
							{anyPaused && (
								<Button variant="ghost" size="sm" onClick={resumeAll}>
									<RiPlayLine />
									{t("queue.resume_all")}
								</Button>
							)}
						</div>
					)}
				</div>
				{held && HeldIcon && (
					<Notice
						icon={<HeldIcon />}
						action={
							<Button size="sm" onClick={downloadNow}>
								{held === "offline" ? t("queue.try_now") : t("queue.now")}
							</Button>
						}
					>
						{held === "hours"
							? t("queue.outside_hours", {
									from: waitsForHours()?.from ?? "",
									to: waitsForHours()?.to ?? "",
								})
							: t(`queue.held.${held}`)}
					</Notice>
				)}
				{groups.length === 0 ? (
					<Notice icon={<RiInboxLine />}>
						{t("settings.downloads.queue.empty")}
					</Notice>
				) : (
					<div className="flex flex-col gap-3">
						{groups.map((group, index) => (
							<QueueGroup
								key={group.installDir}
								group={group}
								index={index}
								count={groups.length}
								rates={rates}
								texts={texts}
								onCancel={() => askCancel(group)}
							/>
						))}
					</div>
				)}
			</section>
		</>
	);
};

export default QueueSection;
