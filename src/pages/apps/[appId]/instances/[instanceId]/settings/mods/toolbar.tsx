import {
	RiAddLine,
	RiFileAddLine,
	RiForbidLine,
	RiMoreLine,
	RiSearchLine,
	RiSortAsc,
	RiStackLine,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import { openDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import BRAND from "#lib/core/brand.js";
import { ORDER_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/order.js";
import { PROFILES_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/profiles.js";

type Filter = "all" | "on" | "updates" | "registry" | "yours";

interface ModToolbarProps {
	query: string;
	onQuery: (query: string) => void;
	filter: Filter;
	onFilter: (filter: Filter) => void;
	enabled: number;
	total: number;
	// How many of the user's mods have an update; not set when none can
	updates?: number;
	// Adding a mod of one's own, or one from a site when the game has any
	onAdd: () => void;
	onBrowse?: () => void;
	addDisabled: boolean;
	// Turns every mod off in the draft; not set when it can't
	onAllOff?: () => void;
}

/** The row over the mods: finding them, adding one, and what acts on all. */
const ModToolbar = ({
	query,
	onQuery,
	filter,
	onFilter,
	enabled,
	total,
	updates,
	onAdd,
	onBrowse,
	addDisabled,
	onAllOff,
}: ModToolbarProps) => {
	const t = useTranslations();
	const menu = useContextMenu();
	// Without custom mods (BRAND_CUSTOM_MODS) every mod is the registry's, so
	// "From the registry" would be the same as "All"
	const filters: Filter[] = [
		"all",
		"on",
		...(updates === undefined ? [] : ["updates" as const]),
		...(BRAND.customMods ? ["registry" as const, "yours" as const] : []),
	];
	return (
		<div className="flex flex-row items-center gap-2">
			<div className="min-w-0 grow">
				<TextInput
					icon={<RiSearchLine />}
					placeholder={t("settings.mods.search")}
					aria-label={t("settings.mods.search")}
					value={query}
					onChange={(e) => onQuery(e.target.value)}
				/>
			</div>
			<span className="hidden shrink-0 px-1 text-xs text-fg-faint tabular-nums @2xl:inline">
				{t("settings.mods.enabled", { enabled, total })}
			</span>
			<Select
				className="w-40 shrink-0"
				aria-label={t("settings.mods.filter.label")}
				value={filter}
				options={filters.map((value) => ({
					value,
					label:
						value === "updates"
							? t("settings.mods.filter.updates", { count: updates ?? 0 })
							: t(`settings.mods.filter.${value}`),
				}))}
				onChange={onFilter}
			/>
			{BRAND.customMods && (
				<Button
					disabled={addDisabled}
					aria-haspopup={onBrowse ? "menu" : undefined}
					onClick={
						onBrowse
							? menu([
									{
										label: t("settings.mods.sites.browse"),
										icon: RiSearchLine,
										onSelect: onBrowse,
									},
									{
										label: t("settings.mods.local.add_own"),
										icon: RiFileAddLine,
										onSelect: onAdd,
									},
								])
							: onAdd
					}
				>
					<RiAddLine />
					{t("settings.mods.local.add")}
				</Button>
			)}
			<Button
				size="icon"
				title={t("settings.mods.more")}
				aria-label={t("settings.mods.more")}
				aria-haspopup="menu"
				onClick={menu([
					{
						label: t("settings.mods.profiles.title"),
						icon: RiStackLine,
						onSelect: () => openDialog(PROFILES_DIALOG),
					},
					{
						label: t("settings.mods.order.title"),
						icon: RiSortAsc,
						onSelect: () => openDialog(ORDER_DIALOG),
					},
					"separator",
					{
						label: t("settings.mods.all_off.button"),
						icon: RiForbidLine,
						disabled: !onAllOff,
						onSelect: () => onAllOff?.(),
					},
				])}
			>
				<RiMoreLine />
			</Button>
		</div>
	);
};

export type { Filter };
export default ModToolbar;
