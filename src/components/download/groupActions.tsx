import {
	RiArrowDownLine,
	RiArrowUpLine,
	RiPauseLine,
	RiPlayLine,
	RiSkipUpLine,
} from "@remixicon/react";
import type { ComponentType } from "react";
import { useTranslations } from "use-intl";
import { canPause } from "#components/download/state.js";
import { useDownload } from "#components/providers/download.js";
import Button from "#components/ui/button.js";
import type { MenuItem } from "#components/ui/contextMenu.js";
import type { DownloadItem } from "#schema/download.js";

interface GroupAction extends MenuItem {
	icon: ComponentType<{ className?: string }>;
}

/** Pausing and moving one game's group in the queue, for its buttons and menu. */
const useGroupActions = () => {
	const t = useTranslations();
	const { pause, resume, isPaused, moveGroup } = useDownload();

	return (
		installDir: string,
		items: DownloadItem[],
		index: number,
		count: number,
	): { pausing?: GroupAction; moving: GroupAction[] } => {
		const paused = isPaused(installDir);
		return {
			pausing: paused
				? {
						label: t("queue.resume"),
						icon: RiPlayLine,
						onSelect: () => resume(installDir),
					}
				: canPause(items)
					? {
							label: t("queue.pause"),
							icon: RiPauseLine,
							onSelect: () => pause(installDir),
						}
					: undefined,
			moving:
				count > 1
					? [
							{
								label: t("queue.front"),
								icon: RiSkipUpLine,
								disabled: index === 0,
								onSelect: () => moveGroup(installDir, "front"),
							},
							{
								label: t("queue.up"),
								icon: RiArrowUpLine,
								disabled: index === 0,
								onSelect: () => moveGroup(installDir, "up"),
							},
							{
								label: t("queue.down"),
								icon: RiArrowDownLine,
								disabled: index === count - 1,
								onSelect: () => moveGroup(installDir, "down"),
							},
						]
					: [],
		};
	};
};

/** A group's move buttons. They keep the focus at either end of the queue. */
const MoveButtons = ({
	game,
	actions,
}: {
	game: string;
	actions: GroupAction[];
}) =>
	actions.length > 0 && (
		<div className="flex flex-row items-center">
			{actions.map(({ label, icon: Icon, disabled, onSelect }) => (
				<Button
					key={label}
					variant="ghost"
					size="sm"
					className={`px-2 ${disabled ? "opacity-50" : ""}`}
					title={label}
					aria-label={`${label}: ${game}`}
					aria-disabled={disabled}
					onClick={(event) => {
						if (disabled) return;
						const button = event.currentTarget;
						onSelect();
						// Moving the group in the page drops it
						requestAnimationFrame(() => button.focus());
					}}
				>
					<Icon />
				</Button>
			))}
		</div>
	);

export { MoveButtons, useGroupActions };
