import { registryApps } from "#lib/tools/core.js";
import type { LibraryEntry } from "#schema/library.js";
import type { RegistryDetails } from "#schema/registry.js";

/*
 * App ids are the registries' own, so two of them can list the same one. Each
 * id opens one registry's app everywhere: the installed game's own registry
 * (see registryId of the library's entry), so another registry added later
 * can't put its files, patches or updates in the game's place.
 */

type Offers = Pick<RegistryDetails, "id" | "apps" | "tools">;

/** Which registry's app each app id opens, by app id. */
const appOwners = (
	registries: Offers[],
	entries: Pick<LibraryEntry, "appId" | "registryId">[],
): ReadonlyMap<string, string> => {
	const offers = new Map<string, string[]>();
	for (const registry of registries)
		for (const { id } of registryApps(registry)) {
			const by = offers.get(id);
			if (!by) offers.set(id, [registry.id]);
			else if (!by.includes(registry.id)) by.push(registry.id);
		}
	const owners = new Map<string, string>();
	for (const [appId, [first]] of offers) owners.set(appId, first);
	const bound = new Set<string>();
	for (const { appId, registryId } of entries) {
		if (!registryId || bound.has(appId)) continue;
		// One that was removed leaves the game to the others that list it
		if (!offers.get(appId)?.includes(registryId)) continue;
		owners.set(appId, registryId);
		bound.add(appId);
	}
	return owners;
};

/** `next`, or `before` when it says the same: nothing made from it changes. */
const keepOwners = (
	before: ReadonlyMap<string, string>,
	next: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> =>
	before.size === next.size &&
	[...next].every(([appId, registryId]) => before.get(appId) === registryId)
		? before
		: next;

/** A registry with only the games and tools whose ids open its own. */
const ownedApps = <T extends Offers>(
	registry: T,
	owners: ReadonlyMap<string, string>,
): T => {
	const own = ({ id }: { id: string }) => owners.get(id) === registry.id;
	const { apps, tools } = registry;
	if (apps.every(own) && (tools ?? []).every(own)) return registry;
	return { ...registry, apps: apps.filter(own), tools: tools?.filter(own) };
};

/** The names of a registry's games and tools another one is used for. */
const shadowedNames = (
	{ id, apps, tools = [] }: Offers,
	owners: ReadonlyMap<string, string>,
): string[] =>
	[...apps, ...tools]
		.filter((app) => (owners.get(app.id) ?? id) !== id)
		.map(({ name }) => name);

export { appOwners, keepOwners, ownedApps, shadowedNames };
