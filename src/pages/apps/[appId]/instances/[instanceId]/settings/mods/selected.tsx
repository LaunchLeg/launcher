import { join } from "@tauri-apps/api/path";
import { useTranslations } from "use-intl";
import { SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import type { EditableFile } from "#lib/instance/keep.js";
import { downloadsFor } from "#lib/instance/variants.js";
import {
	conflictsWith,
	dependentsOf,
	isModEnabled,
	requirementsOf,
} from "#lib/mods/core.js";
import {
	choiceKey,
	settingKey,
	shownSetting,
	versionKey,
} from "#lib/mods/draft.js";
import {
	isSupportedMod,
	modPartsWith,
	offeredVersions,
	settingsFor,
} from "#lib/mods/parts.js";
import { openPath } from "#lib/system/open.js";
import type { ModProps } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/controls.js";
import ModDetailsDialog, {
	type DetailsTab,
	type SettingView,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/details.js";
import {
	type ModsView,
	modNames,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/view.js";
import type { ModDetails } from "#schema/registry.js";

/** Under the dialog's switch: what it will do, or why it can't move. */
const UseHint = ({ mod, view }: ModProps) => {
	const t = useTranslations();
	if (!isSupportedMod(mod))
		return (
			<span className="text-warning">{t("settings.mods.unsupported")}</span>
		);
	if (view.switchPending(mod))
		return (
			<span className="text-highlight">
				{view.wanted(mod)
					? t("settings.mods.pending_on")
					: t("settings.mods.pending_off")}
			</span>
		);
	const unused = view.unusedReason(mod);
	if (unused) return <span className="text-warning">{unused}</span>;
	if (view.lastOfGroup(mod)) return t("settings.mods.group.last");
	const blockers = view.blockersOf(mod);
	return blockers.length
		? t("settings.mods.blocked", { names: modNames(blockers) })
		: t("settings.mods.use_hint");
};

/** When a mod downloads, whether it is a default, and its relations. */
const useModFacts = (mod: ModDetails | undefined, view: ModsView) => {
	const t = useTranslations();
	if (!mod) return [];
	const { mods, rules } = view;
	const relations = [
		["requires", requirementsOf(mod, mods)],
		["required_by", dependentsOf(mod, mods)],
		[
			"conflicts",
			mods.filter(
				(other) =>
					conflictsWith(rules, mod, other) && other.group !== mod.group,
			),
		],
	] as const;
	const overlap = view.overlapText(mod.id);
	return [
		{
			key: "stage",
			label: t(`settings.mods.stage.${mod.when}.label`),
			hint: t(`settings.mods.stage.${mod.when}.hint`),
		},
		...(mod.default
			? [
					{
						key: "default",
						label: t("settings.mods.default.label"),
						hint: t("settings.mods.default.hint"),
					},
				]
			: []),
		...relations
			.filter(([, related]) => related.length)
			.map(([key, related]) => ({
				key,
				label: t(`settings.mods.${key}.label`, { names: modNames(related) }),
				hint: t(`settings.mods.${key}.hint`),
			})),
		...(overlap
			? [
					{
						key: "overlap",
						label: overlap,
						hint: t("settings.mods.order.hint"),
					},
				]
			: []),
	];
};

interface SelectedModProps {
	// The dialog is there without one too, for opening it
	mod: ModDetails | undefined;
	view: ModsView;
	tab: DetailsTab;
	onTab: (tab: DetailsTab) => void;
	// What its config files hold now, by setting id
	current: Record<string, string>;
	// Its files the player may edit
	editable: EditableFile[];
	// Puts its kept files back; not set when there are none
	onRestore?: () => void;
}

/** The details dialog of the mod picked on the screen. */
const SelectedModDialog = ({
	mod,
	view,
	tab,
	onTab,
	current,
	editable,
	onRestore,
}: SelectedModProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { variant, entry, draft, frozen } = view;
	const facts = useModFacts(mod, view);
	const version = mod ? view.shownVersion(mod) : undefined;
	const choices = mod ? view.shownChoices(mod) : { offered: [], picks: {} };
	const parts =
		mod && variant
			? modPartsWith(mod, variant, { version, choices: choices.picks })
			: undefined;
	const settings: SettingView[] =
		mod && variant
			? settingsFor(mod, variant).map((setting) => {
					const key = settingKey(mod.id, setting.id);
					const raw = draft.value(key);
					return {
						setting,
						value: shownSetting(setting, raw),
						isSet: raw !== undefined && raw !== "",
						pending: draft.isPending(key),
						current: current[setting.id],
					};
				})
			: [];

	return (
		<ModDetailsDialog
			mod={mod}
			tab={tab}
			onTab={onTab}
			disabled={frozen}
			useRow={
				mod && (
					<SettingRow
						label={t("settings.mods.use")}
						hint={<UseHint mod={mod} view={view} />}
						htmlFor={`mod-dialog-${mod.id}`}
					>
						<Switch
							id={`mod-dialog-${mod.id}`}
							checked={view.wanted(mod)}
							disabled={frozen || view.switchLocked(mod)}
							onCheckedChange={(on) => view.setWanted(mod, on)}
						/>
					</SettingRow>
				)
			}
			facts={facts}
			versions={mod && variant ? offeredVersions(mod, variant) : []}
			version={version}
			versionPending={!!mod && draft.isPending(versionKey(mod.id))}
			onVersion={(id) => mod && view.setVersion(mod, id)}
			versionBlocked={(id) => {
				const blockers = mod ? view.versionBlockers(mod, id) : [];
				return blockers.length
					? t("settings.mods.version.blocked", { names: modNames(blockers) })
					: undefined;
			}}
			choices={choices.offered}
			picks={choices.picks}
			choicePending={(id) => !!mod && draft.isPending(choiceKey(mod.id, id))}
			onChoice={(choiceId, optionId) =>
				mod && draft.set(choiceKey(mod.id, choiceId), optionId)
			}
			settings={settings}
			onSetting={(setting, value) =>
				mod && draft.set(settingKey(mod.id, setting.id), value)
			}
			onReset={(setting) =>
				mod && draft.set(settingKey(mod.id, setting.id), "")
			}
			downloads={parts && variant ? downloadsFor(parts.downloads, variant) : []}
			remove={parts?.remove}
			editable={editable}
			onOpenFile={(path) => {
				join(entry.installPath, path)
					.then(openPath)
					.catch((err) => showError(err));
			}}
			onRestore={onRestore}
			enabled={!!mod && isModEnabled(mod, entry)}
		/>
	);
};

export default SelectedModDialog;
