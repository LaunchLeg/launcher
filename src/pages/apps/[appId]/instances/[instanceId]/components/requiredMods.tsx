import { RiPuzzle2Line } from "@remixicon/react";
import { useId } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog from "#components/ui/dialog.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	type ModOption,
	ModOptionFields,
	type ModOptionHandlers,
} from "#pages/apps/[appId]/instances/[instanceId]/components/download/sources.js";
import useModOptions from "#pages/apps/[appId]/instances/[instanceId]/hooks/modOptions.js";
import type { ModPicks } from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { Group, ModDetails, Os } from "#schema/registry.js";

/** A required group and the mods it offers, as the pickers show it. */
interface GroupChoice {
	group: Group;
	mods: ModDetails[];
}

interface RequiredModPickerProps {
	choices: GroupChoice[];
	// The mod picked per group id
	picks: Record<string, string>;
	onPick: (groupId: string, modId: string) => void;
	disabled?: boolean;
	// The versions and sources of the picked mods, shown under them
	options?: ModOptionHandlers & { rows: ModOption[] };
}

/**
 * One list per required group, to pick the mod the game needs (such as the
 * client that brings its executable). Exactly one is picked in each.
 */
const RequiredModPicker = ({
	choices,
	picks,
	onPick,
	disabled,
	options,
}: RequiredModPickerProps) => {
	// A page has several pickers, and radios of one name are one group: only
	// one of them all would show as picked
	const scope = useId();
	return (
		<div className="flex flex-col gap-3">
			{choices.map(({ group, mods }) => (
				<fieldset key={group.id} className="flex flex-col gap-1.5">
					<legend className="mb-1.5 flex flex-col gap-0.5 px-0.5">
						<span className="text-[13px] text-fg-muted">{group.name}</span>
						{group.description && (
							<span className="text-xs leading-4.5 text-fg-subtle">
								{group.description}
							</span>
						)}
					</legend>
					<div className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
						{mods.map((mod) => {
							const checked = picks[group.id] === mod.id;
							const id = `${scope}-${group.id}-${mod.id}`;
							const option = checked
								? options?.rows.find((row) => row.mod.id === mod.id)
								: undefined;
							return (
								<div
									key={mod.id}
									className={`border-line not-first:border-t ${checked ? "bg-tint" : ""}`}
								>
									<label
										htmlFor={id}
										className="flex cursor-pointer flex-row items-start gap-3 px-3 py-2.5 transition-colors duration-150 ease-out-quint hover:bg-raised"
									>
										<input
											id={id}
											type="radio"
											name={`${scope}-${group.id}`}
											className="mt-0.5 size-4 shrink-0 accent-accent-400"
											checked={checked}
											disabled={disabled}
											onChange={() => onPick(group.id, mod.id)}
										/>
										<span className="flex min-w-0 flex-col gap-0.5">
											<span className="text-[13px] leading-5 text-fg">
												{mod.name}
											</span>
											{mod.description && (
												<span className="text-xs leading-4.5 text-fg-subtle">
													{mod.description}
												</span>
											)}
										</span>
									</label>
									{options && option && (
										// In line with the name, past the radio
										<div className="flex flex-col gap-1.5 pr-3 pb-2.5 pl-10">
											<ModOptionFields
												option={option}
												onVersion={options.onVersion}
												onPick={options.onPick}
											/>
										</div>
									)}
								</div>
							);
						})}
					</div>
				</fieldset>
			))}
		</div>
	);
};

interface RequiredModDialogProps
	extends Pick<LaunchTarget, "appData" | "instanceData"> {
	variant: Os | undefined;
	pickState: PickState;
	mods: ModPicks;
	busy: boolean;
	onConfirm: () => void;
}

const REQUIRED_MOD_DIALOG = "required-mod-dialog";

/**
 * Shown when an instance's files are there but the mod the game needs is
 * not: picking one, at a version when it has several, installs it.
 */
const RequiredModDialog = ({
	appData,
	instanceData,
	variant,
	pickState,
	mods,
	busy,
	onConfirm,
}: RequiredModDialogProps) => {
	const t = useTranslations();
	const { groupChoices, picks, pickGroupMod } = mods;
	const { modOptionRows, pickDialogVersion, pickModSource } = useModOptions({
		appData,
		instanceData,
		variant,
		pickState,
		// No sizes here, so nothing is asked for them (nor for a Steam sign-in)
		mods: { ...mods, applyAddonPicks: pickState.setAddonPicks },
		estimate: { loadSizes: () => {}, loadManifests: async () => {} },
	});
	const complete = groupChoices.every(({ group }) => picks[group.id]);
	return (
		<Dialog
			id={REQUIRED_MOD_DIALOG}
			width="md"
			title={t("version.required_mod.title")}
			description={t("version.required_mod.description")}
		>
			<RequiredModPicker
				choices={groupChoices}
				picks={picks}
				onPick={pickGroupMod}
				disabled={busy}
				options={{
					rows: modOptionRows,
					onVersion: pickDialogVersion,
					onPick: pickModSource,
				}}
			/>
			<div className="flex flex-row justify-end border-t border-line pt-3">
				<Button
					variant="primary"
					disabled={busy || !complete}
					onClick={onConfirm}
				>
					<RiPuzzle2Line />
					{t("version.required_mod.install")}
				</Button>
			</div>
		</Dialog>
	);
};

export type { GroupChoice };
export { REQUIRED_MOD_DIALOG, RequiredModDialog, RequiredModPicker };
