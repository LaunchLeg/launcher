import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	RegistryDetails,
} from "#schema/registry.js";

/*
 * Games and versions their registry gave another id (`renamedFrom`). Files,
 * settings, backups and shortcuts are all kept under the id a game was
 * installed with, so nothing of the player's is moved: a game they have under
 * an earlier id goes on under it here, and only what is shown says the new
 * version. The registries' saved copies stay as their authors wrote them.
 */

interface Has {
	entries: readonly Pick<
		LibraryEntry,
		"appId" | "instanceId" | "registryId" | "own"
	>[];
	settings: Readonly<Record<string, AppSettings>>;
	/** A saved registry couldn't be read, so which ones there are isn't known */
	unreadable: boolean;
}

/** By registry id: the ids its games and their versions go by here. */
type Renames = Record<
	string,
	// By the registry's id for the game; versions by the registry's version
	Record<string, { id: string; versions: Record<string, string> }>
>;

type Offers = Pick<RegistryDetails, "id" | "apps" | "tools">;

const renamesOf = (
	registries: readonly Offers[],
	{ entries, settings, unreadable }: Has,
): Renames => {
	const ids = new Set(registries.map(({ id }) => id));
	const listed = new Set(
		registries.flatMap(({ apps, tools = [] }) =>
			[...apps, ...tools].map(({ id }) => id),
		),
	);
	const entriesOf = (appId: string) =>
		entries.filter((entry) => entry.appId === appId);
	// Another registry's game is not this one's to rename, unless that
	// registry is gone
	const isOurs = (registryId: string, appId: string) =>
		entriesOf(appId).every(
			(entry) =>
				!entry.own &&
				(!entry.registryId ||
					entry.registryId === registryId ||
					(!unreadable && !ids.has(entry.registryId))),
		);
	const hasSettings = (appId: string) => Object.hasOwn(settings, appId);

	const renames: Renames = {};
	for (const registry of registries) {
		const taken = new Set<string>();
		for (const app of registry.apps) {
			// Most of what can be thousands of games
			if (
				!app.renamedFrom?.length &&
				!app.instances.some(({ renamedFrom }) => renamedFrom?.length)
			)
				continue;
			const id =
				(entriesOf(app.id).length === 0 &&
					app.renamedFrom?.find(
						(old) =>
							!listed.has(old) &&
							!taken.has(old) &&
							isOurs(registry.id, old) &&
							(entriesOf(old).length > 0 ||
								(hasSettings(old) && !hasSettings(app.id))),
					)) ||
				app.id;
			taken.add(id);

			const versions: Record<string, string> = {};
			const installed = new Set(
				entriesOf(id).map(({ instanceId }) => instanceId),
			);
			const played = settings[id]?.playtime ?? {};
			const has = (version: string) =>
				installed.has(version) || Object.hasOwn(played, version);
			const used = new Set(app.instances.map(({ version }) => version));
			if (isOurs(registry.id, id))
				for (const { version, renamedFrom = [] } of app.instances) {
					if (installed.has(version)) continue;
					const free = renamedFrom.filter((old) => !used.has(old));
					const old =
						free.find((name) => installed.has(name)) ??
						(has(version) ? undefined : free.find(has));
					if (old === undefined) continue;
					used.add(old);
					versions[version] = old;
				}
			if (id === app.id && !Object.keys(versions).length) continue;
			renames[registry.id] ??= {};
			renames[registry.id][app.id] = { id, versions };
		}
	}
	return renames;
};

/** The names it had before, with the one the registry gives it now as another. */
const otherNames = (
	before: readonly string[] | undefined,
	now: string,
	local: string,
) => [...new Set([...(before ?? []), now])].filter((name) => name !== local);

const renamedApp = (
	app: AppDetails,
	{ id, versions }: { id: string; versions: Record<string, string> },
): AppDetails => {
	const local = (version: string) =>
		Object.hasOwn(versions, version) ? versions[version] : version;
	const forLocal = <T extends { instances?: string[] }>(
		list: T[] | undefined,
	) =>
		list?.map((item) =>
			item.instances ? { ...item, instances: item.instances.map(local) } : item,
		);
	return {
		...app,
		id,
		renamedFrom:
			id === app.id ? app.renamedFrom : otherNames(app.renamedFrom, app.id, id),
		mods: forLocal(app.mods),
		patches: forLocal(app.patches),
		modSources: forLocal(app.modSources),
		instances: app.instances.map((instance) => {
			const version = local(instance.version);
			return version === instance.version
				? instance
				: {
						...instance,
						version,
						shownAs: instance.version,
						renamedFrom: otherNames(
							instance.renamedFrom,
							instance.version,
							version,
						),
					};
		}),
	};
};

/** The registry with its games under the ids they go by here. */
const withRenames = <T extends Offers>(registry: T, renames: Renames): T => {
	const own = renames[registry.id];
	return own
		? {
				...registry,
				apps: registry.apps.map((app) =>
					Object.hasOwn(own, app.id) ? renamedApp(app, own[app.id]) : app,
				),
			}
		: registry;
};

/** The game an id is about: the one that has it, else the one that had it. */
const findApp = <T extends Pick<AppDetails, "id" | "renamedFrom">>(
	apps: readonly T[],
	appId: string,
): T | undefined =>
	apps.find(({ id }) => id === appId) ??
	apps.find(({ renamedFrom }) => renamedFrom?.includes(appId));

const findVersion = (
	{ instances }: Pick<AppDetails, "instances">,
	name: string,
): InstanceDetails | undefined =>
	instances.find(({ version }) => version === name) ??
	instances.find(({ renamedFrom }) => renamedFrom?.includes(name));

/** What a version is called: by its registry now, whatever it is here. */
const shownVersion = ({
	version,
	shownAs,
}: Pick<InstanceDetails, "version" | "shownAs">): string => shownAs ?? version;

/** The same of an installed one, whether or not a registry lists it. */
const entryVersion = ({
	instanceId,
	snapshot,
}: Pick<LibraryEntry, "instanceId" | "snapshot">): string =>
	snapshot?.shownAs ?? instanceId;

export type { Renames };
export {
	entryVersion,
	findApp,
	findVersion,
	renamesOf,
	shownVersion,
	withRenames,
};
