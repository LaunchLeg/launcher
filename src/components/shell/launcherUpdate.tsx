import { RiDownloadCloud2Line, RiRestartLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	checkForUpdate,
	restartToUpdate,
	useUpdateProgress,
} from "#lib/system/updater.js";

/**
 * The launcher's own update: that one is out, how far its download is, then
 * the button that restarts into it. Nothing otherwise.
 */
const LauncherUpdate = ({ compact = false }: { compact?: boolean }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const progress = useUpdateProgress();
	if (!progress) return null;

	if (progress.status === "installed") {
		const label = t("updater.restart");
		return (
			<Button
				variant="primary"
				size={compact ? "icon" : "md"}
				className={compact ? "mx-auto" : "mb-1 w-full"}
				title={compact ? label : undefined}
				aria-label={compact ? label : undefined}
				onClick={() => restartToUpdate().catch((err) => showError(err))}
			>
				<RiRestartLine />
				{!compact && label}
			</Button>
		);
	}

	if (progress.status === "available") {
		const label = t("updater.out", { version: progress.version });
		return (
			<Button
				variant="secondary"
				size={compact ? "icon" : "md"}
				className={compact ? "mx-auto" : "mb-1 w-full"}
				title={label}
				aria-label={compact ? label : undefined}
				onClick={() => checkForUpdate().catch((err) => showError(err))}
			>
				<RiDownloadCloud2Line />
				{!compact && <span className="truncate">{label}</span>}
			</Button>
		);
	}

	const { percent } = progress;
	const label =
		percent === undefined
			? t("updater.downloading")
			: t("updater.downloading_percent", { percent });
	return (
		<div
			title={compact ? label : undefined}
			className={`flex shrink-0 flex-col gap-1.5 px-2.5 py-2 text-xs text-fg-subtle tabular-nums ${compact ? "items-center" : ""}`}
		>
			{compact ? (
				<RiDownloadCloud2Line className="size-4.5" />
			) : (
				<span className="truncate">{label}</span>
			)}
			<div
				role="progressbar"
				aria-label={t("updater.downloading")}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={percent}
				className="h-1 w-full overflow-hidden rounded-progress bg-track"
			>
				<div
					className="h-full origin-left rounded-progress bg-progress transition-transform duration-300 ease-out-quint"
					style={{ transform: `scaleX(${(percent ?? 0) / 100})` }}
				/>
			</div>
		</div>
	);
};

export default LauncherUpdate;
