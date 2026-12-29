import { useTranslations } from "use-intl";
import { useAppSettings, useLibrary } from "#components/providers/library.js";
import { type MenuEntry, useContextMenu } from "#components/ui/contextMenu.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	pickedPresetIds,
	presetSections,
	selectedPresets,
	togglePreset,
} from "#lib/launch/options.js";
import type { Os } from "#schema/registry.js";

interface GamePresetsOptions extends LaunchTarget {
	variant: Os | undefined;
}

/**
 * The startup presets the game starts with, and a menu to pick others by the
 * Launch button. As in the settings, but saved right away.
 */
const useGamePresets = ({
	appId,
	instanceId,
	appData,
	variant,
}: GamePresetsOptions) => {
	const t = useTranslations();
	const library = useLibrary();
	const { userPresets = [] } = useAppSettings(appId).settings;
	const sections = presetSections(appData, variant);
	const used = selectedPresets(
		appData,
		userPresets,
		variant,
		pickedPresetIds(library.getEntry(appId, instanceId)),
	);
	const picked = used.map((preset) => preset.id);
	const save = (launchPresets: string[]) =>
		library.updateEntry(appId, instanceId, {
			launchPresets,
			launchPreset: undefined,
		});

	const contextMenu = useContextMenu();
	const presetMenu = contextMenu(() => {
		const entry = (
			preset: { id: string; name: string; default?: boolean },
			exclusive: boolean,
		): MenuEntry => {
			const on = picked.includes(preset.id);
			return {
				key: preset.id,
				label: preset.name,
				checked: on,
				hint: preset.default ? t("launch.presets.default") : undefined,
				// One of an exclusive group is unpicked by None
				onSelect: () =>
					save(
						togglePreset(appData, variant, picked, preset.id, exclusive || !on),
					),
			};
		};
		const entries: MenuEntry[] = [];
		for (const { group, presets } of sections) {
			const title =
				group?.name ??
				(sections.length > 1 ? t("launch.presets.other") : undefined);
			entries.push("separator");
			if (title) entries.push({ heading: title });
			const exclusive = group?.exclusive === true;
			entries.push(...presets.map((preset) => entry(preset, exclusive)));
			if (exclusive) {
				const ids = new Set(presets.map((preset) => preset.id));
				entries.push({
					key: `none:${group.id}`,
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
				...userPresets.map((preset) => entry(preset, false)),
			);
		return entries;
	});

	return {
		offered: sections.length > 0 || userPresets.length > 0,
		names: used.map((preset) => preset.name),
		presetMenu,
	};
};

type GamePresets = ReturnType<typeof useGamePresets>;

export type { GamePresets };
export default useGamePresets;
