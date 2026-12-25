import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import Dialog from "#components/ui/dialog.js";
import RadioRow from "#components/ui/radio.js";
import Select from "#components/ui/select.js";
import {
	SettingRow,
	settingsCard,
	settingsRow,
} from "#components/ui/settings.js";
import Tabs from "#components/ui/tabs.js";
import type { EditableFile } from "#lib/instance/keep.js";
import type { SettingValue } from "#lib/mods/parts.js";
import type { OfferedChoice, Picks } from "#lib/tasks/resolve.js";
import ModFiles from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/files.js";
import SettingControl from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/setting.js";
import type {
	DownloadConfig,
	KnownSetting,
	ModDetails,
	ModVersion,
} from "#schema/registry.js";

const MOD_DIALOG = "mod-dialog";

type DetailsTab = "overview" | "settings" | "versions" | "files";

/** A setting as the dialog shows it. */
interface SettingView {
	setting: KnownSetting;
	value: SettingValue;
	isSet: boolean;
	pending: boolean;
	// What its config file holds now, when it was read
	current?: string;
}

// The settings without a group (or in one the mod doesn't define) under no
// heading, then each of the mod's setting groups that has some, in order
const settingSections = (mod: ModDetails, settings: SettingView[]) => {
	const groups = mod.settingGroups ?? [];
	const known = new Set(groups.map((group) => group.id));
	const loose = settings.filter(
		(view) => !view.setting.group || !known.has(view.setting.group),
	);
	return [
		...(loose.length ? [{ id: "", settings: loose }] : []),
		...groups.flatMap((group) => {
			const inGroup = settings.filter(
				(view) => view.setting.group === group.id,
			);
			return inGroup.length
				? [
						{
							id: group.id,
							name: group.name,
							description: group.description,
							settings: inGroup,
						},
					]
				: [];
		}),
	] as {
		id: string;
		name?: string;
		description?: string;
		settings: SettingView[];
	}[];
};

interface ModDetailsDialogProps {
	mod: ModDetails | undefined;
	tab: DetailsTab;
	onTab: (tab: DetailsTab) => void;
	// Nothing can change (the game runs, changes are being applied)
	disabled: boolean;
	// The row with the mod's switch (or why it has none)
	useRow: ReactNode;
	// Facts about it: when it downloads, whether it is a default, relations
	facts: { key: string; label: string; hint: string }[];
	versions: ModVersion[];
	version: string | undefined;
	versionPending: boolean;
	onVersion: (id: string) => void;
	// Why a version can't be picked (a mod that is on rules it out), if so
	versionBlocked: (id: string) => string | undefined;
	// The choices offered with the version shown, and the options shown
	choices: OfferedChoice[];
	picks: Picks;
	choicePending: (choiceId: string) => boolean;
	onChoice: (choiceId: string, optionId: string) => void;
	settings: SettingView[];
	onSetting: (setting: KnownSetting, value: SettingValue) => void;
	onReset: (setting: KnownSetting) => void;
	// The files of the version shown
	downloads: DownloadConfig[];
	remove?: string[];
	// The mod's files the player may edit, see ModFiles
	editable: EditableFile[];
	onOpenFile: (path: string) => void;
	onRestore?: () => void;
	enabled: boolean;
}

/** Everything about one mod, in tabs: what it is, its settings, versions and files. */
const ModDetailsDialog = ({
	mod,
	tab,
	onTab,
	disabled,
	useRow,
	facts,
	versions,
	version,
	versionPending,
	onVersion,
	versionBlocked,
	choices,
	picks,
	choicePending,
	onChoice,
	settings,
	onSetting,
	onReset,
	downloads,
	remove,
	editable,
	onOpenFile,
	onRestore,
	enabled,
}: ModDetailsDialogProps) => {
	const t = useTranslations();
	const tabs = [
		{ id: "overview" as const, label: t("settings.mods.tabs.overview") },
		...(settings.length
			? [
					{
						id: "settings" as const,
						label: t("settings.mods.tabs.settings"),
						badge: settings.filter((s) => s.isSet).length || undefined,
					},
				]
			: []),
		...(versions.length > 1
			? [{ id: "versions" as const, label: t("settings.mods.tabs.versions") }]
			: []),
		{ id: "files" as const, label: t("settings.mods.tabs.files") },
	];
	// A tab the mod lacks opens its overview
	const open = tabs.some((x) => x.id === tab) ? tab : "overview";

	return (
		<Dialog
			id={MOD_DIALOG}
			width="lg"
			title={mod?.name}
			description={mod?.description}
		>
			{mod && (
				<Tabs
					tabs={tabs}
					value={open}
					onChange={onTab}
					label={t("settings.mods.tabs.label")}
				>
					{open === "overview" && (
						<div className={settingsCard}>
							{useRow}
							{choices
								.filter((choice) => choice.options.length > 1)
								.map((choice) => {
									const picked = choice.options.find(
										({ id }) => id === picks[choice.id],
									);
									const pending = choicePending(choice.id);
									return (
										<SettingRow
											key={choice.id}
											label={choice.name}
											hint={
												<span className="flex flex-col gap-0.5">
													{picked?.description && (
														<span>{picked.description}</span>
													)}
													<span className={pending ? "text-highlight" : ""}>
														{pending
															? t("settings.mods.choice.pending")
															: t("settings.mods.choice.hint")}
													</span>
												</span>
											}
											htmlFor={`mod-choice-${mod.id}-${choice.id}`}
										>
											<Select
												id={`mod-choice-${mod.id}-${choice.id}`}
												className="w-48"
												value={picks[choice.id]}
												options={choice.options.map(({ id, name }) => ({
													value: id,
													label: name,
												}))}
												onChange={(id) => onChoice(choice.id, id)}
												disabled={disabled}
											/>
										</SettingRow>
									);
								})}
							{facts.map((fact) => (
								<div
									key={fact.key}
									className={`flex flex-col gap-0.5 ${settingsRow}`}
								>
									<span className="text-[13px] text-fg">{fact.label}</span>
									<span className="text-xs leading-4.5 text-fg-subtle">
										{fact.hint}
									</span>
								</div>
							))}
						</div>
					)}
					{open === "settings" && (
						<>
							{settingSections(mod, settings).map((section) => (
								<div key={section.id} className="flex flex-col gap-1.5">
									{section.name && (
										<div className="flex flex-col gap-0.5 px-0.5">
											<h3 className="type-label text-[13px] text-fg-subtle">
												{section.name}
											</h3>
											{section.description && (
												<span className="text-xs leading-4.5 text-fg-faint">
													{section.description}
												</span>
											)}
										</div>
									)}
									<div className={settingsCard}>
										{section.settings.map((view) => (
											<SettingControl
												key={view.setting.id}
												id={`mod-setting-${mod.id}-${view.setting.id}`}
												setting={view.setting}
												value={view.value}
												isSet={view.isSet}
												pending={view.pending}
												current={view.current}
												disabled={disabled}
												onChange={(value) => onSetting(view.setting, value)}
												onReset={() => onReset(view.setting)}
											/>
										))}
									</div>
								</div>
							))}
							<span className="px-0.5 text-xs leading-4.5 text-fg-faint">
								{t("settings.mods.setting.footer")}
							</span>
						</>
					)}
					{open === "versions" && (
						<>
							<div className={settingsCard}>
								{versions.map((v) => {
									const blocked =
										version === v.id ? undefined : versionBlocked(v.id);
									return (
										<RadioRow
											key={v.id}
											id={`mod-version-${mod.id}-${v.id}`}
											name={`mod-version-${mod.id}`}
											checked={version === v.id}
											disabled={disabled || !!blocked}
											onSelect={() => onVersion(v.id)}
											label={v.name}
											hint={
												blocked ? (
													<span className="flex flex-col gap-0.5">
														{v.description && <span>{v.description}</span>}
														<span>{blocked}</span>
													</span>
												) : (
													v.description
												)
											}
											trailing={
												v.default && (
													<span className="text-[11px] text-fg-faint">
														{t("settings.mods.version.default")}
													</span>
												)
											}
										/>
									);
								})}
							</div>
							<span className="px-0.5 text-xs leading-4.5 text-fg-faint">
								{versionPending
									? t("settings.mods.version.pending")
									: t("settings.mods.version.hint")}
							</span>
						</>
					)}
					{open === "files" && (
						<ModFiles
							downloads={downloads}
							remove={remove}
							editable={editable}
							onOpen={onOpenFile}
							onRestore={onRestore}
							enabled={enabled}
							disabled={disabled}
						/>
					)}
				</Tabs>
			)}
		</Dialog>
	);
};

export type { DetailsTab, SettingView };
export { MOD_DIALOG };
export default ModDetailsDialog;
