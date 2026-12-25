import { currentVariant } from "#lib/instance/variants.js";
import {
	availableMods,
	isModEnabled,
	modRules,
	resolveMods,
} from "#lib/mods/core.js";
import { usableLocalModsOf } from "#lib/mods/local.js";
import { modVersion } from "#lib/mods/parts.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

/**
 * The mods there are for an instance, and the names of those that are used:
 * requirements and conflicts can keep one that is on out.
 */
const instanceMods = (
	app: AppDetails | undefined,
	instance: InstanceDetails | undefined,
	entry: LibraryEntry | undefined,
) => {
	const variant =
		app && instance ? currentVariant(app, instance, entry) : undefined;
	const mods =
		app && instance && variant ? availableMods(app, instance, variant) : [];
	const local = usableLocalModsOf(entry);
	const used =
		app && instance && variant
			? resolveMods(
					modRules(
						app,
						instance,
						variant,
						(mod) => modVersion(mod, entry, variant)?.id,
						mods,
					),
					(mod) => isModEnabled(mod, entry),
					(mod) => entry?.mods?.[mod.id] !== undefined,
				)
			: [];
	return {
		registryMods: mods.length,
		offered: mods.map(({ name }) => name),
		localMods: local.length,
		enabled: [...used, ...local.filter((mod) => mod.enabled)].map(
			({ name }) => name,
		),
	};
};

export { instanceMods };
