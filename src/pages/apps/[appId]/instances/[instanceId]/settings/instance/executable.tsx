import { RiFileSearchLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { platform } from "@tauri-apps/plugin-os";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { SettingField } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	type ExecutableCandidate,
	findExecutables,
	gameNames,
	relativeExecutable,
} from "#lib/instance/executable.js";
import { entryVariant, searchesExecutable } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { declaredExecutable } from "#lib/mods/core.js";
import type { InstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface ExecutableFieldProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	variant: Os | undefined;
	draft: InstanceDraft;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
}

/**
 * Whether the user picks the file to start: neither the registry nor a mod in
 * use names it.
 */
const picksExecutable = (
	{ appData, instanceData }: LaunchTarget,
	entry: LibraryEntry,
	variant: Os | undefined,
): boolean =>
	!!variant &&
	searchesExecutable(appData, instanceData) &&
	!declaredExecutable(appData, instanceData, entry, variant);

/** The file the game starts, for an app whose registry names none. */
const ExecutableField = ({
	target: { appData, instanceData },
	entry,
	variant,
	draft,
	gameRunning,
	folderPending,
}: ExecutableFieldProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const os = platform();

	// Files in the folder that may be the game, for an app whose registry
	// names none (see lib/instance/executable), to pick another from
	const [candidates, setCandidates] = useState<ExecutableCandidate[]>([]);
	const searchable = searchesExecutable(appData, instanceData);
	const searchDir = entry.installPath;
	const searchOs = entryVariant(entry);
	const searchNames = gameNames(appData, instanceData);
	const namesKey = searchNames.join("\n");
	useEffect(() => {
		setCandidates([]);
		if (!searchable || !searchDir || !searchOs) return;
		let live = true;
		findExecutables(searchDir, searchOs, namesKey.split("\n"))
			.then((found) => {
				if (live) setCandidates(found);
			})
			.catch((err) =>
				console.warn("Looking for the game's executable failed:", err),
			);
		return () => {
			live = false;
		};
	}, [searchable, searchDir, searchOs, namesKey]);

	// Another file than the ones found is picked from the folder; it has to be
	// in it
	const pickedExecutable = draft.value("executable");
	const executableOptions = [
		...candidates.map((candidate) => ({
			value: candidate.path,
			label: candidate.path,
			description: bytesToSize(candidate.size),
		})),
		...(pickedExecutable &&
		!candidates.some((candidate) => candidate.path === pickedExecutable)
			? [{ value: pickedExecutable, label: pickedExecutable }]
			: []),
	];
	const handleBrowseExecutable = async () => {
		const chosen = await open({
			defaultPath: entry.installPath,
			...(variant === "windows" && {
				filters: [
					{
						name: t("settings.instance.executable.filter"),
						extensions: ["exe"],
					},
				],
			}),
		});
		if (typeof chosen !== "string") return;
		const file = relativeExecutable(
			entry.installPath,
			chosen,
			os === "windows",
		);
		if (!file) {
			await showError("errors.launcher.executable_outside", {
				params: { path: entry.installPath },
			});
			return;
		}
		draft.set("executable", file);
	};

	return (
		<SettingField
			label={t("settings.instance.executable.label")}
			hint={t("settings.instance.executable.hint")}
			htmlFor="instance-executable"
		>
			<div className="flex flex-row items-center gap-1.5">
				{executableOptions.length > 0 ? (
					<Select
						id="instance-executable"
						className="min-w-0 grow"
						value={pickedExecutable || undefined}
						options={executableOptions}
						onChange={(file) => draft.set("executable", file)}
						disabled={gameRunning || folderPending}
					/>
				) : (
					<span
						id="instance-executable"
						className="min-w-0 grow px-1 text-[13px] text-fg-subtle"
					>
						{t("settings.instance.executable.none")}
					</span>
				)}
				<Button
					variant="secondary"
					size="sm"
					onClick={handleBrowseExecutable}
					disabled={gameRunning || folderPending}
				>
					<RiFileSearchLine className="size-4" />
					{t("settings.instance.executable.browse")}
				</Button>
			</div>
		</SettingField>
	);
};

export { picksExecutable };
export default ExecutableField;
