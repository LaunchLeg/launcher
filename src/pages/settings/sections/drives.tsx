import { RiErrorWarningLine, RiHardDrive2Line } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import type { ActivityStats, DriveStats } from "#lib/download/activity.js";
import Bar from "#pages/settings/sections/bar.js";
import { remainingOf, sizeText } from "#pages/settings/sections/queue/sizes.js";
import type { DownloadItem } from "#schema/download.js";

/** Each drive's free space, and whether what the queue still needs fits. */
const DrivesSection = ({
	pending,
	stats,
}: {
	pending: DownloadItem[];
	stats?: ActivityStats;
}) => {
	const t = useTranslations();
	const drives: DriveStats[] = stats?.drives ?? [];
	const stillNeeded = (drive: DriveStats) =>
		pending
			.filter((i) => drive.paths.includes(i.moveTo ?? i.installDir))
			.reduce((a, i) => a + remainingOf(i), 0);

	return (
		<SettingsSection
			title={t("settings.downloads.drives.title")}
			footer={t("settings.downloads.drives.footer")}
		>
			{drives.length === 0 ? (
				<div className={`${settingsRow} text-xs text-fg-faint`}>
					{stats
						? t("settings.downloads.drives.empty")
						: t("settings.downloads.chart.waiting")}
				</div>
			) : (
				drives.map((drive) => {
					const used = Math.max(0, drive.totalSpace - drive.availableSpace);
					const needed = stillNeeded(drive);
					const short = needed > drive.availableSpace;
					const name = drive.name
						? `${drive.name} (${drive.mount})`
						: drive.mount;
					const details = [
						drive.fileSystem,
						drive.removable
							? t("settings.downloads.drives.removable")
							: undefined,
					].filter((d): d is string => !!d);
					return (
						<div
							key={drive.mount}
							className={`${settingsRow} flex flex-col gap-1.5`}
						>
							<div className="flex flex-row items-center gap-2.5">
								<RiHardDrive2Line className="size-4 shrink-0 text-fg-faint" />
								<div className="flex min-w-0 grow flex-row items-baseline gap-2">
									<span className="truncate text-[13px] text-fg">{name}</span>
									{details.length > 0 && (
										<span className="shrink-0 text-xs text-fg-faint">
											{details.join(" · ")}
										</span>
									)}
									{drive.paths.length > 0 && (
										<span className="shrink-0 text-xs text-highlight">
											{t("settings.downloads.drives.used")}
										</span>
									)}
								</div>
								<span className="shrink-0 text-xs text-fg-subtle tabular-nums">
									{t("settings.downloads.drives.space", {
										free: sizeText(drive.availableSpace),
										total: sizeText(drive.totalSpace),
									})}
								</span>
							</div>
							<Bar
								percent={
									drive.totalSpace > 0 ? (used / drive.totalSpace) * 100 : 0
								}
								label={name}
							/>
							{needed > 0 && (
								<span
									className={`flex flex-row items-center gap-1.5 text-xs tabular-nums ${short ? "text-danger-fg" : "text-fg-subtle"}`}
								>
									{short && (
										<RiErrorWarningLine className="size-3.5 shrink-0" />
									)}
									{short
										? t("settings.downloads.drives.short", {
												size: sizeText(needed),
											})
										: t("settings.downloads.drives.needs", {
												size: sizeText(needed),
											})}
								</span>
							)}
						</div>
					);
				})
			)}
		</SettingsSection>
	);
};

export default DrivesSection;
