import { RiCloseLine, RiRefreshLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import {
	MoveButtons,
	useGroupActions,
} from "#components/download/groupActions.js";
import { useDownload } from "#components/providers/download.js";
import Button from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import { settingsCard, settingsRow } from "#components/ui/settings.js";
import {
	cancellable,
	type Group,
} from "#pages/settings/sections/queue/groups.js";
import QueueItem from "#pages/settings/sections/queue/item.js";
import { sizeText } from "#pages/settings/sections/queue/sizes.js";
import type { ItemTexts } from "#pages/settings/sections/queue/texts.js";

interface QueueGroupProps {
	group: Group;
	// Its place in the queue, of how many
	index: number;
	count: number;
	// Bytes per second of each item, by id
	rates: Record<string, number>;
	texts: ItemTexts;
	// Asks before its downloads stop
	onCancel: () => void;
}

/** Everything going into one game's folder, with its buttons and menu. */
const QueueGroup = ({
	group,
	index,
	count,
	rates,
	texts,
	onCancel,
}: QueueGroupProps) => {
	const t = useTranslations();
	const { cancel, retry, holdOf } = useDownload();
	const groupActions = useGroupActions();
	const menu = useContextMenu();
	const { pausing, moving } = groupActions(
		group.installDir,
		group.items,
		index,
		count,
	);
	const PauseIcon = pausing?.icon;
	const counting = group.items.some((i) => i.retry && !holdOf(i));
	const askCancel = () => {
		// The game stays where it was
		if (group.items[0].moveTo || group.items[0].copyFrom) {
			cancel(group.installDir);
			return;
		}
		onCancel();
	};
	const cancelLabel = group.items[0].moveTo
		? t("move.cancel")
		: group.items[0].copyFrom
			? t("steam_copy.cancel")
			: t("version.download.cancel");
	const groupDone = group.items.reduce((a, i) => a + i.progress.size, 0);
	const groupTotal = group.items.reduce((a, i) => a + i.total.size, 0);
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the menu repeats the buttons
		<div
			className={settingsCard}
			onContextMenu={menu([
				...(pausing ? [pausing] : []),
				...moving,
				"separator",
				...(cancellable(group)
					? [
							{
								label: cancelLabel,
								icon: RiCloseLine,
								danger: true,
								onSelect: askCancel,
							},
						]
					: []),
			])}
		>
			<div
				className={`${settingsRow} flex flex-row items-center justify-between gap-4`}
			>
				<div className="flex min-w-0 flex-col">
					<span className="truncate text-[13px] font-medium text-fg">
						{group.game}
						{group.instance && (
							<span className="font-normal text-fg-subtle">
								{" · "}
								{group.instance}
							</span>
						)}
					</span>
					<span
						className="truncate font-mono text-[11px] text-fg-faint"
						title={group.installDir}
					>
						{group.installDir}
					</span>
				</div>
				<div className="flex shrink-0 flex-row items-center gap-3">
					{groupTotal > 0 && (
						<span className="text-xs text-fg-subtle tabular-nums">
							{t("version.download.progress", {
								done: sizeText(groupDone),
								total: sizeText(groupTotal),
							})}
						</span>
					)}
					{group.items.some((i) => i.error) && (
						<Button
							variant="primary"
							size="sm"
							onClick={() => retry(group.installDir)}
						>
							<RiRefreshLine />
							{t("version.download.retry")}
						</Button>
					)}
					{counting && (
						<Button size="sm" onClick={() => retry(group.installDir)}>
							<RiRefreshLine />
							{t("queue.try_now")}
						</Button>
					)}
					<MoveButtons game={group.game} actions={moving} />
					{pausing && PauseIcon && (
						<Button
							size="sm"
							aria-label={`${pausing.label}: ${group.game}`}
							onClick={pausing.onSelect}
						>
							<PauseIcon />
							{pausing.label}
						</Button>
					)}
					{cancellable(group) && (
						<Button size="sm" title={cancelLabel} onClick={askCancel}>
							<RiCloseLine />
							{t("common.cancel")}
						</Button>
					)}
				</div>
			</div>
			{group.items.map((item) => (
				<QueueItem
					key={item.id}
					item={item}
					speed={rates[item.id]}
					game={group.game}
					texts={texts}
				/>
			))}
		</div>
	);
};

export default QueueGroup;
