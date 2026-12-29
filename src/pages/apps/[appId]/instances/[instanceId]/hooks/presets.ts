import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRunningGuard } from "#components/providers/running.js";
import { type MenuEntry, useContextMenu } from "#components/ui/contextMenu.js";
import { entryVariant } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	pickedPresetIds,
	presetSections,
	selectedPresets,
	togglePreset,
} from "#lib/launch/options.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { TOOL_VERSION, toolApp } from "#lib/tools/core.js";
import type { Os, ToolDetails } from "#schema/registry.js";

interface GamePresetsOptions extends LaunchTarget {
	variant: Os | undefined;
	// The tool the game opens in
	tool: ToolDetails | undefined;
}

/**
 * The startup presets the game starts with, its own and those of the tool it
 * opens in, and a menu to pick others by the Launch button. As in the
 * settings, but saved right away.
 */
const useGamePresets = ({
	appId,
	instanceId,
	appData,
	instanceData,
	variant,
	tool,
}: GamePresetsOptions) => {
	const t = useTranslations();
	const library = useLibrary();
	const blockedByRunningGame = useRunningGuard();

	// The presets of the game, or of its tool, and their part of the menu
	const presetsOf = (
		{ appId, instanceId, appData, instanceData }: LaunchTarget,
		os: Os | undefined,
	) => {
		const saved = library.getEntry(appId, instanceId);
		const { userPresets = [] } = library.appSettings[appId] ?? {};
		const sections = presetSections(appData, os);
		const used = selectedPresets(
			appData,
			userPresets,
			os,
			pickedPresetIds(saved),
		);
		const picked = used.map((preset) => preset.id);

		const save = async (launchPresets: string[]) => {
			if (!saved || !os) return;
			// A running program is found by its file, which may not change. The
			// tool can be running with another game.
			const starts = (entry: typeof saved) =>
				instanceExecutable(appData, instanceData, entry, os);
			const running = starts(saved);
			if (
				running &&
				running !== starts({ ...saved, launchPresets }) &&
				(await blockedByRunningGame(
					appId,
					instanceId,
					saved.installPath,
					running,
				))
			)
				return;
			await library.updateEntry(appId, instanceId, {
				launchPresets,
				launchPreset: undefined,
			});
		};
		const item = (
			preset: { id: string; name: string; default?: boolean },
			exclusive: boolean,
		): MenuEntry => {
			const on = picked.includes(preset.id);
			return {
				key: `${appId}:${preset.id}`,
				label: preset.name,
				checked: on,
				hint: preset.default ? t("launch.presets.default") : undefined,
				// One of an exclusive group is unpicked by None
				onSelect: () =>
					save(togglePreset(appData, os, picked, preset.id, exclusive || !on)),
			};
		};
		const menu = () => {
			const entries: MenuEntry[] = [];
			for (const { group, presets } of sections) {
				const title =
					group?.name ??
					(sections.length > 1 ? t("launch.presets.other") : undefined);
				entries.push("separator");
				if (title) entries.push({ heading: title });
				const exclusive = group?.exclusive === true;
				entries.push(...presets.map((preset) => item(preset, exclusive)));
				if (exclusive) {
					const ids = new Set(presets.map((preset) => preset.id));
					entries.push({
						key: `${appId}:none:${group.id}`,
						label: t("launch.presets.none"),
						checked: !picked.some((id) => ids.has(id)),
						onSelect: () => save(picked.filter((id) => !ids.has(id))),
					});
				}
			}
			if (userPresets.length)
				entries.push(
					"separator",
					{ heading: t("launch.presets.yours") },
					...userPresets.map((preset) => item(preset, false)),
				);
			return entries;
		};
		return {
			offered: sections.length > 0 || userPresets.length > 0,
			names: used.map((preset) => preset.name),
			menu,
		};
	};

	const own = presetsOf({ appId, instanceId, appData, instanceData }, variant);
	// Picks are kept in the tool's library entry, so it has to be installed
	const toolEntry = tool && library.getEntry(tool.id, TOOL_VERSION);
	const asApp = tool && toolApp(tool);
	const toolPresets =
		toolEntry && asApp
			? presetsOf(
					{
						appId: asApp.id,
						instanceId: TOOL_VERSION,
						appData: asApp,
						instanceData: asApp.instances[0],
					},
					entryVariant(toolEntry),
				)
			: undefined;

	const contextMenu = useContextMenu();
	const presetMenu = contextMenu(() => [
		...own.menu(),
		...(tool && toolPresets?.offered
			? [
					"separator" as const,
					{ heading: t("version.presets.tool", { tool: tool.name }) },
					...toolPresets.menu().slice(1),
				]
			: []),
	]);

	return {
		offered: own.offered || !!toolPresets?.offered,
		names: [...own.names, ...(toolPresets?.names ?? [])],
		presetMenu,
	};
};

type GamePresets = ReturnType<typeof useGamePresets>;

export type { GamePresets };
export default useGamePresets;
