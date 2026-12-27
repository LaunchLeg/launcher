import { useId } from "react";
import { useTranslations } from "use-intl";
import Select from "#components/ui/select.js";
import { settingsCard } from "#components/ui/settings.js";
import type { OfferedChoice, Picks } from "#lib/tasks/resolve.js";
import type { ModDetails, ModVersion } from "#schema/registry.js";

/**
 * A mod installed along with the game, with its versions and where its
 * files can come from, when there is a choice.
 */
interface ModOption {
	mod: ModDetails;
	// Its versions offered, when there are several
	versions: ModVersion[];
	// The version it installs at
	version: string | undefined;
	// Why a version can't be picked (a mod that is on rules it out), if so
	versionBlocked: (id: string) => string | undefined;
	// Its choices with more than one option offered
	choices: OfferedChoice[];
	// The option each choice uses
	picks: Picks;
}

interface ModOptionHandlers {
	onVersion: (modId: string, versionId: string) => void;
	onPick: (modId: string, choiceId: string, optionId: string) => void;
}

/**
 * A row per thing to pick of a mod: its version, then where each part
 * downloads from.
 */
const ModOptionFields = ({
	option: { mod, versions, version, versionBlocked, choices, picks },
	onVersion,
	onPick,
}: ModOptionHandlers & { option: ModOption }) => {
	const t = useTranslations();
	// The page's dialogs show the same mods
	const scope = useId();
	return (
		<>
			{versions.length > 1 && (
				<div className="flex flex-row items-center justify-between gap-4">
					<label
						htmlFor={`${scope}-version`}
						className="truncate text-xs text-fg-subtle"
					>
						{t("version.download.mods.version")}
					</label>
					<Select
						id={`${scope}-version`}
						className="w-52 shrink-0"
						value={version}
						options={versions.map((v) => {
							const blocked =
								v.id === version ? undefined : versionBlocked(v.id);
							return {
								value: v.id,
								label: v.default
									? t("version.download.mods.default", { name: v.name })
									: v.name,
								description: blocked ?? v.description,
								disabled: !!blocked,
							};
						})}
						onChange={(id) => onVersion(mod.id, id)}
					/>
				</div>
			)}
			{choices.map((choice) => {
				const id = `${scope}-source-${choice.id}`;
				return (
					<div
						key={id}
						className="flex flex-row items-center justify-between gap-4"
					>
						<label htmlFor={id} className="truncate text-xs text-fg-subtle">
							{choice.name}
						</label>
						<Select
							id={id}
							className="w-52 shrink-0"
							value={picks[choice.id]}
							options={choice.options.map((option) => ({
								value: option.id,
								label: option.name,
								description: option.description,
							}))}
							onChange={(optionId) => onPick(mod.id, choice.id, optionId)}
						/>
					</div>
				);
			})}
		</>
	);
};

interface ModOptionsPickerProps extends ModOptionHandlers {
	options: ModOption[];
}

/**
 * The mods that install along with the game, each with what there is to pick
 * of it. Compact lists, as a game may bring several mods; the instance's own
 * choices are tiles above, and updates and DLC have theirs in their own rows
 * (see AddonPicker).
 */
const ModOptionsPicker = ({
	options,
	onVersion,
	onPick,
}: ModOptionsPickerProps) => {
	const t = useTranslations();
	return (
		<fieldset className="flex flex-col gap-1.5">
			<legend className="mb-1.5 flex flex-col gap-0.5 px-0.5">
				<span className="text-[13px] text-fg-muted">
					{t("version.download.mods.legend")}
				</span>
				<span className="text-xs leading-4.5 text-fg-subtle">
					{t("version.download.mods.hint")}
				</span>
			</legend>
			<div className={settingsCard}>
				{options.map((option) => (
					<div
						key={option.mod.id}
						className="flex flex-col gap-1.5 px-3 py-2.5"
					>
						<span className="truncate text-[13px] leading-5 font-medium text-fg">
							{option.mod.name}
						</span>
						<ModOptionFields
							option={option}
							onVersion={onVersion}
							onPick={onPick}
						/>
					</div>
				))}
			</div>
		</fieldset>
	);
};

export type { ModOption, ModOptionHandlers };
export { ModOptionFields };
export default ModOptionsPicker;
