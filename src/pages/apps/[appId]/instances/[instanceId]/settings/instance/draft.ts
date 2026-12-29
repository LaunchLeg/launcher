import { useState } from "react";
import { useLibrary } from "#components/providers/library.js";
import {
	draftScope,
	useDraft,
	useInstantSave,
} from "#components/settings/draft.js";
import { useErrors } from "#lib/core/hooks.js";
import { checkPrefix } from "#lib/launch/compat.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	effectiveArgsMode,
	pickedPresetIds,
	selectedPresets,
} from "#lib/launch/options.js";
import { instanceExecutable } from "#lib/mods/core.js";
import type {
	AppSettings,
	LibraryEntry,
	UpdatePolicy,
} from "#schema/library.js";
import type { Os, SteamRuntime } from "#schema/registry.js";

interface InstanceDraftOptions {
	// The installed variant
	variant: Os | undefined;
	appSettings: AppSettings;
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
}

/**
 * The instance's settings as saved, and the draft its sections edit: what
 * has nothing to weigh up is saved at once, the rest waits to be applied.
 */
const useInstanceDraft = (
	{ appId, instanceId, appData, instanceData }: LaunchTarget,
	entry: LibraryEntry,
	{ variant, appSettings, blockedByRunningGame }: InstanceDraftOptions,
) => {
	const { showError } = useErrors();
	const { updateEntry } = useLibrary();

	// Edits wait in a draft until applied; see components/settings/draft
	const draft = useDraft(draftScope(appId, instanceId, "instance"), {
		launchArgs: entry.launchArgs ?? "",
		// What the arguments do to the ones before them; stored arguments
		// without a mode replace them, as they did before there was a choice
		argsMode: effectiveArgsMode(entry.launchArgs, entry.argsMode),
		// The presets in use: the registry's defaults until some are picked.
		// Ones no longer offered are left out.
		launchPresets: selectedPresets(
			appData,
			appSettings.userPresets,
			variant,
			pickedPresetIds(entry),
		).map((preset) => preset.id),
		env: entry.env ?? "",
		protonTool: entry.protonTool ?? "",
		protonPrefix: entry.protonPrefix ?? "",
		protonLog: entry.protonLog ?? false,
		wrapper: entry.wrapper ?? "",
		// Empty: the registry's
		steamRuntime: (entry.steamRuntime ?? "") as SteamRuntime | "",
		hidden: entry.hidden ?? false,
		// Empty: as the launcher's settings say
		updates: (entry.updates ?? "") as UpdatePolicy | "",
		installPath: entry.installPath ?? "",
		// The file the game starts, for an app whose registry names none
		executable: entry.executable ?? "",
		// The tool a game a tool opens opens in; empty: picked for it
		tool: entry.tool ?? "",
	});
	const [applying, setApplying] = useState(false);
	// What has nothing to weigh up is saved at once
	const waiting = useInstantSave(
		draft,
		["protonTool", "steamRuntime", "protonLog", "hidden", "tool", "updates"],
		async (changes) => {
			await updateEntry(appId, instanceId, {
				// A build picked here replaces the old free-text value
				...("protonTool" in changes && {
					protonTool: changes.protonTool || undefined,
					protonVersion: undefined,
				}),
				...("steamRuntime" in changes && {
					steamRuntime: changes.steamRuntime || undefined,
				}),
				...("protonLog" in changes && {
					protonLog: changes.protonLog || undefined,
				}),
				...("hidden" in changes && { hidden: changes.hidden }),
				...("updates" in changes && {
					updates: changes.updates || undefined,
				}),
				...("tool" in changes && { tool: changes.tool || undefined }),
			}).catch((err) => showError(err));
		},
	);

	const handleApply = async () => {
		if (!draft.count) return;
		const changes = draft.changes;
		setApplying(true);
		try {
			// The game runs from the folder in use; switching it underneath a
			// running game would lose track of it
			if (changes.installPath !== undefined && (await blockedByRunningGame()))
				return;
			// Nor may the presets name another file for it to be found by
			const starts = (launchPresets?: string[]) =>
				variant &&
				instanceExecutable(
					appData,
					instanceData,
					launchPresets ? { ...entry, launchPresets } : entry,
					variant,
				);
			if (
				changes.launchPresets &&
				starts(changes.launchPresets) !== starts() &&
				(await blockedByRunningGame())
			)
				return;
			// Resetting deletes what is in the prefix: it may not be a folder
			// that holds the game or the home folder
			const prefix = changes.protonPrefix?.trim();
			if (prefix)
				await checkPrefix(prefix, changes.installPath ?? entry.installPath);
			await updateEntry(appId, instanceId, {
				...("launchArgs" in changes && {
					launchArgs: changes.launchArgs || undefined,
				}),
				// The mode is always written along with the arguments, so a stored
				// value means what the screen showed
				...(("launchArgs" in changes || "argsMode" in changes) && {
					argsMode:
						changes.argsMode ??
						// Stored arguments without a mode replaced the ones before
						// them; cleared, they give those back, as they used to
						(entry.argsMode === undefined && !changes.launchArgs?.trim()
							? "append"
							: draft.value("argsMode")),
				}),
				...("launchPresets" in changes && {
					launchPresets: changes.launchPresets,
					launchPreset: undefined,
				}),
				...("env" in changes && {
					env: changes.env?.trim() ? changes.env : undefined,
				}),
				...("protonPrefix" in changes && {
					protonPrefix: changes.protonPrefix?.trim() || undefined,
				}),
				...("wrapper" in changes && {
					wrapper: changes.wrapper?.trim() || undefined,
				}),
				...("executable" in changes && {
					executable: changes.executable || undefined,
				}),
				// The records were about the files in the old folder, and so
				// was the executable found there. The new one is the user's own.
				...(changes.installPath && {
					installPath: changes.installPath,
					checksums: undefined,
					executable: undefined,
					createdFolder: undefined,
				}),
			});
			draft.applied(changes);
		} catch (err) {
			await showError(err);
		} finally {
			setApplying(false);
		}
	};

	return { draft, waiting, applying, apply: handleApply };
};

type InstanceDraft = ReturnType<typeof useInstanceDraft>["draft"];

export type { InstanceDraft };
export { useInstanceDraft };
