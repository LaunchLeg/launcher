import { RiHardDrive3Line } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { invokeCommand } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize, type DiskSpace } from "#lib/core/utils.js";
import { openPath } from "#lib/system/open.js";
import Card, {
	CardFigure,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";

/** The disk the game is on: its part, the rest that is taken, what is free. */
const Disk = ({
	size,
	taken,
	space,
}: {
	size: number;
	// What is on it besides the game
	taken: number;
	space: DiskSpace;
}) => {
	const t = useTranslations();
	const part = (bytes: number) => ({
		width: `${Math.min(100, (Math.max(0, bytes) / space.totalBytes) * 100)}%`,
	});
	return (
		<div className="mt-auto flex flex-col gap-1.5">
			<div
				aria-hidden="true"
				className="flex h-1.5 flex-row overflow-hidden rounded-progress bg-track"
			>
				<span className="shrink-0 bg-chart-1" style={part(size)} />
				<span className="bg-line-bright" style={part(taken)} />
			</div>
			<span className="truncate text-xs text-fg-muted tabular-nums">
				{t("cards.free", {
					free: bytesToSize(space.availableBytes),
					total: bytesToSize(space.totalBytes),
				})}
			</span>
		</div>
	);
};

/** What an installed game takes on disk; opens its folder. */
const FolderCard = ({
	dir,
	space,
}: {
	dir: string;
	space: DiskSpace | undefined;
}) => {
	const t = useTranslations();
	const { showError } = useErrors();
	// null when it can't be measured
	const [size, setSize] = useState<number | null>();
	useEffect(() => {
		setSize(undefined);
		let live = true;
		invokeCommand<(number | null)[]>("folder_sizes", { dirs: [dir] })
			.then(([bytes]) => {
				if (live) setSize(bytes ?? null);
			})
			.catch((err) => {
				console.warn("Measuring the game failed:", err);
				if (live) setSize(null);
			});
		return () => {
			live = false;
		};
	}, [dir]);

	return (
		<Card
			icon={RiHardDrive3Line}
			title={t("cards.names.folder")}
			label={t("cards.open_folder")}
			onOpen={() =>
				openPath(dir).catch((err) =>
					showError(err, { defaultKey: "errors.launcher.open_folder_failed" }),
				)
			}
		>
			<CardFigure>
				{size === undefined
					? t("cards.measuring")
					: size
						? bytesToSize(size)
						: t("cards.open_folder")}
			</CardFigure>
			<span className="truncate text-xs text-fg-muted">{dir}</span>
			{!!space?.totalBytes && (
				<Disk
					size={size ?? 0}
					taken={space.usedBytes - (size ?? 0)}
					space={space}
				/>
			)}
		</Card>
	);
};

export { Disk };
export default FolderCard;
