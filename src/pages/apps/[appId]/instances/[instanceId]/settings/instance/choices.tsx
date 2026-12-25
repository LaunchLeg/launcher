import { RiCheckLine, RiCloseLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { SettingRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { entryChoices, instanceChoices } from "#lib/instance/choices.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { GameFiles } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/files.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface ChoiceRowsProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	variant: Os | undefined;
	files: GameFiles;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
}

/**
 * The instance's choices, such as where its files come from (see
 * lib/instance/choices). Another option brings its files over the ones
 * there, like Verify does.
 */
const ChoiceRows = ({
	target: { appId, instanceId, instanceData },
	entry,
	variant,
	files: { savesKept, startVerify },
	gameRunning,
	folderPending,
	blockedByRunningGame,
}: ChoiceRowsProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { updateEntry } = useLibrary();
	// An option picked in one of the instance's choices, waiting for the
	// user to confirm downloading the files again with it
	const [switchTo, setSwitchTo] = useState<
		{ choice: string; option: string } | undefined
	>(undefined);

	const choices = variant
		? instanceChoices(instanceData, variant).filter(
				(choice) => choice.options.length > 1,
			)
		: [];
	const picks = variant ? entryChoices(instanceData, entry, variant) : {};
	const handleChoice = async (choice: string, option: string) => {
		setSwitchTo(undefined);
		if (
			!variant ||
			picks[choice] === option ||
			folderPending ||
			(await blockedByRunningGame()) ||
			!(await savesKept(entry, "verify"))
		)
			return;
		const recorded = { ...picks, [choice]: option };
		try {
			// Its files may start from another one, looked for once they came
			await updateEntry(appId, instanceId, {
				choices: recorded,
				executable: undefined,
			});
		} catch (err) {
			await showError(err, { defaultKey: "errors.library.save_failed" });
			return;
		}
		startVerify({ ...entry, choices: recorded }, variant);
	};
	const switchName =
		switchTo &&
		(choices
			.find((choice) => choice.id === switchTo.choice)
			?.options.find((option) => option.id === switchTo.option)?.name ??
			switchTo.option);

	return (
		<>
			{choices.map((choice) => (
				<SettingRow
					key={choice.id}
					label={choice.name}
					hint={t("settings.instance.choice.hint")}
					htmlFor={`instance-choice-${choice.id}`}
				>
					<Select
						id={`instance-choice-${choice.id}`}
						className="w-56"
						value={
							switchTo?.choice === choice.id
								? switchTo.option
								: picks[choice.id]
						}
						options={choice.options.map(({ id, name }) => ({
							value: id,
							label: name,
						}))}
						onChange={(id) =>
							setSwitchTo(
								id === picks[choice.id]
									? undefined
									: { choice: choice.id, option: id },
							)
						}
						disabled={gameRunning || folderPending}
					/>
				</SettingRow>
			))}
			{switchTo && (
				<div className="flex flex-row flex-wrap items-center gap-1.5 px-3 py-2">
					<span className="px-1 text-[13px] text-fg-muted">
						{t("settings.instance.choice.confirm", {
							name: switchName ?? switchTo.option,
						})}
					</span>
					<Button
						variant="primary"
						size="sm"
						onClick={() => handleChoice(switchTo.choice, switchTo.option)}
					>
						<RiCheckLine className="size-4" />
						{t("common.confirm")}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						onClick={() => setSwitchTo(undefined)}
					>
						<RiCloseLine className="size-4" />
						{t("common.cancel")}
					</Button>
				</div>
			)}
		</>
	);
};

export default ChoiceRows;
