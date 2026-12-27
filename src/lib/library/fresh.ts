import type { RegistryDetails } from "#schema/registry.js";

/*
 * What registries listed since the player last looked: new games, and new
 * versions of known ones. Worked out from what each registry listed before,
 * so it asks nothing of the registries' authors.
 */

interface Fresh {
	// By registry, then by app: the versions listed when last compared
	known: Record<string, Record<string, string[]>>;
	// By app: the new versions not looked at yet, or none for a new game
	fresh: Record<string, string[]>;
}

const NOTHING_FRESH: Fresh = { known: {}, fresh: {} };

type Listed = Pick<RegistryDetails, "id"> & {
	apps: {
		id: string;
		renamedFrom?: string[];
		instances: {
			version: string;
			hidden?: boolean;
			renamedFrom?: string[];
		}[];
	}[];
};

/**
 * Adds what the registries list for the first time. All that a registry just
 * added has is known, not new. The same object when nothing changed.
 */
const compareListed = (before: Fresh, registries: readonly Listed[]): Fresh => {
	const known = { ...before.known };
	const fresh = { ...before.fresh };
	let changed = false;
	for (const { id, apps } of registries) {
		const last = before.known[id];
		const now = Object.fromEntries(
			apps.map((app) => [
				app.id,
				app.instances.flatMap(({ version, hidden }) =>
					hidden ? [] : [version],
				),
			]),
		);
		if (last && JSON.stringify(last) === JSON.stringify(now)) continue;
		changed = true;
		known[id] = now;
		if (!last) continue;
		for (const app of apps) {
			const appId = app.id;
			const versions = now[appId];
			// What it was listed under before, when it got another id
			const listedAs = [appId, ...(app.renamedFrom ?? [])].find((name) =>
				Object.hasOwn(last, name),
			);
			if (listedAs === undefined) {
				// Another registry may have had the same game for long
				const elsewhere = Object.values(before.known).some((listed) =>
					Object.hasOwn(listed, appId),
				);
				if (!elsewhere) fresh[appId] = [];
				continue;
			}
			const added = versions.filter(
				(version) =>
					![
						version,
						...(app.instances.find((instance) => instance.version === version)
							?.renamedFrom ?? []),
					].some((name) => last[listedAs].includes(name)),
			);
			const waiting = Object.hasOwn(fresh, appId) ? fresh[appId] : undefined;
			// A new game stays one, whatever versions it gets
			if (added.length && waiting?.length !== 0)
				fresh[appId] = [...new Set([...(waiting ?? []), ...added])];
		}
	}
	return changed ? { known, fresh } : before;
};

/** The game was looked at; without an id, all of them were. */
const withSeen = (state: Fresh, appId?: string): Fresh => {
	if (appId === undefined) return { ...state, fresh: {} };
	const { [appId]: _, ...fresh } = state.fresh;
	return { ...state, fresh };
};

export type { Fresh };
export { compareListed, NOTHING_FRESH, withSeen };
