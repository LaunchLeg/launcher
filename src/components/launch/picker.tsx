import { RiDeleteBinLine, RiPencilLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import RadioRow from "#components/ui/radio.js";
import { settingsCard } from "#components/ui/settings.js";
import { INSTALL_DIR, parseEnv } from "#lib/launch/env.js";
import {
	joinArgs,
	presetGroupsFor,
	presetsFor,
	registryArgs,
	togglePreset,
} from "#lib/launch/options.js";
import type { UserPreset } from "#schema/library.js";
import type { AppDetails, Group, Os, PresetDetails } from "#schema/registry.js";

interface PresetPickerProps {
	app: Pick<AppDetails, "presets" | "presetGroups">;
	os: Os | undefined;
	userPresets: UserPreset[];
	// The ids picked, as the draft has them
	picked: string[];
	onChange: (ids: string[]) => void;
	onEditUser?: (preset: UserPreset) => void;
	onDeleteUser?: (preset: UserPreset) => void;
	disabled?: boolean;
}

// What a preset does, in one quiet line: the file it starts, its arguments,
// then its variables
const Adds = ({
	file,
	args,
	env,
}: {
	file?: string;
	args?: string;
	env?: string[];
}) =>
	file || args || env?.length ? (
		<span className="block truncate font-mono text-[11px] leading-4 text-fg-faint">
			{[file, args, env?.length ? env.join(" ") : undefined]
				.filter(Boolean)
				.join(" · ")}
		</span>
	) : null;

/**
 * The registry's presets and the user's own, to pick any number of. In an
 * exclusive group they are radios with None; elsewhere checkboxes.
 */
const PresetPicker = ({
	app,
	os,
	userPresets,
	picked,
	onChange,
	onEditUser,
	onDeleteUser,
	disabled,
}: PresetPickerProps) => {
	const t = useTranslations();
	const offered = presetsFor(app, os);
	const groups = presetGroupsFor(app);
	const known = new Set(groups.map((group) => group.id));
	const isOn = (id: string) => picked.includes(id);
	const set = (id: string, on: boolean) =>
		onChange(togglePreset(app, os, picked, id, on));

	const hint = (preset: PresetDetails) => (
		<>
			{preset.description && (
				<span className="block">{preset.description}</span>
			)}
			<Adds
				file={os && preset.executable?.[os]}
				args={
					os ? joinArgs(registryArgs(preset.args, os, INSTALL_DIR)) : undefined
				}
				env={preset.env?.map((v) => `${v.name}=${v.value}`)}
			/>
		</>
	);

	const registryRow = (preset: PresetDetails, group?: Group) => {
		const exclusive = !!group && group.exclusive === true;
		return (
			<RadioRow
				key={preset.id}
				id={`preset-${preset.id}`}
				type={exclusive ? "radio" : "checkbox"}
				name={exclusive ? `preset-group-${group.id}` : undefined}
				checked={isOn(preset.id)}
				disabled={disabled}
				onSelect={() => set(preset.id, exclusive ? true : !isOn(preset.id))}
				label={preset.name}
				hint={hint(preset)}
				trailing={
					preset.default && (
						<span className="text-[11px] text-fg-faint">
							{t("launch.presets.default")}
						</span>
					)
				}
			/>
		);
	};

	const sections = [
		...groups.map((group) => ({
			key: group.id,
			title: group.name,
			description: group.description,
			group,
			presets: offered.filter((p) => p.group === group.id),
		})),
		{
			key: "",
			title: groups.length ? t("launch.presets.other") : undefined,
			description: undefined,
			group: undefined,
			presets: offered.filter((p) => !p.group || !known.has(p.group)),
		},
	].filter((section) => section.presets.length);
	// Nothing to pick: no empty box adding a gap above the buttons
	if (!sections.length && !userPresets.length) return null;

	return (
		<div className="flex flex-col gap-3">
			{sections.map((section) => {
				const exclusive = !!section.group && section.group.exclusive === true;
				return (
					<fieldset key={section.key} className="flex flex-col gap-1.5">
						{section.title && (
							<legend className="mb-1.5 flex flex-col gap-0.5 px-0.5">
								<span className="text-xs text-fg-muted">{section.title}</span>
								{section.description && (
									<span className="text-xs leading-4.5 text-fg-faint">
										{section.description}
									</span>
								)}
							</legend>
						)}
						<div className={settingsCard}>
							{section.presets.map((preset) =>
								registryRow(preset, section.group),
							)}
							{exclusive && (
								<RadioRow
									id={`preset-group-${section.key}-none`}
									name={`preset-group-${section.key}`}
									checked={!section.presets.some((p) => isOn(p.id))}
									disabled={disabled}
									onSelect={() =>
										onChange(
											picked.filter(
												(id) => !section.presets.some((p) => p.id === id),
											),
										)
									}
									label={t("launch.presets.none")}
								/>
							)}
						</div>
					</fieldset>
				);
			})}
			{userPresets.length > 0 && (
				<fieldset className="flex flex-col gap-1.5">
					<legend className="mb-1.5 px-0.5 text-xs text-fg-muted">
						{t("launch.presets.yours")}
					</legend>
					<div className={settingsCard}>
						{userPresets.map((preset) => (
							<RadioRow
								key={preset.id}
								id={`preset-${preset.id}`}
								type="checkbox"
								checked={isOn(preset.id)}
								disabled={disabled}
								onSelect={() => set(preset.id, !isOn(preset.id))}
								label={preset.name}
								hint={
									<>
										{preset.description && (
											<span className="block">{preset.description}</span>
										)}
										<Adds
											args={preset.args}
											env={Object.entries(parseEnv(preset.env)).map(
												([name, value]) => `${name}=${value}`,
											)}
										/>
									</>
								}
								trailing={
									<>
										{onEditUser && (
											<Button
												variant="ghost"
												size="icon"
												className="size-7"
												disabled={disabled}
												aria-label={t("launch.presets.edit", {
													name: preset.name,
												})}
												onClick={() => onEditUser(preset)}
											>
												<RiPencilLine />
											</Button>
										)}
										{onDeleteUser && (
											<Button
												variant="ghost"
												size="icon"
												className="size-7"
												disabled={disabled}
												aria-label={t("launch.presets.delete", {
													name: preset.name,
												})}
												onClick={() => onDeleteUser(preset)}
											>
												<RiDeleteBinLine />
											</Button>
										)}
									</>
								}
							/>
						))}
					</div>
				</fieldset>
			)}
		</div>
	);
};

export default PresetPicker;
