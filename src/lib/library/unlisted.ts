import { entryVariant, launchFile } from "#lib/instance/variants.js";
import { compareNames } from "#lib/library/catalog.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { sameValue } from "#lib/settings/draft.js";
import type { InstanceSnapshot, LibraryEntry } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

/*
 * Installed games no registry lists any more. Their files stay on disk, and
 * their entries remember what it takes to play them:
 *
 * - A version taken out of its game, which is still listed, goes on as one of
 *   the game's versions, last (delistedInstances). It has no tasks: its links
 *   may bring another version's files by now, so nothing downloads it again.
 * - A game taken out, or whose registry was removed, shows apart in the
 *   Library (unlistedEntries).
 */

/** A version its game no longer lists, as its entry remembers it. */
interface DelistedInstance {
	appId: string;
	instance: InstanceDetails;
}

/**
 * What to remember of a listed instance. The files the app names are written
 * out: the app may name the next version's by the time they are needed.
 */
const instanceSnapshot = (
	app: AppDetails,
	{
		assets: _,
		hidden: __,
		tasks: ___,
		notice: ____,
		renamedFrom: _____,
		...instance
	}: InstanceDetails,
): InstanceSnapshot => {
	const file = launchFile(app, instance);
	const executable = {
		...app.launch?.executable,
		...instance.launch?.executable,
	};
	const launch = {
		...instance.launch,
		...(Object.keys(executable).length && { executable }),
		...(file && { file }),
	};
	return {
		...instance,
		...(Object.keys(launch).length && { launch }),
	};
};

/**
 * A delisted version from its entry. One installed before snapshots were
 * kept has only its names and the file it started.
 */
const delistedInstance = (
	app: AppDetails,
	entry: LibraryEntry,
): InstanceDetails => {
	const instance: InstanceDetails = {
		...(entry.snapshot ?? { name: entry.instanceName }),
		version: entry.instanceId,
		tasks: [],
	};
	const os = entryVariant(entry) ?? "windows";
	const file = entry.startFile ?? entry.executable;
	if (
		!file ||
		launchFile(app, instance) ||
		instance.launch?.executable?.[os] ||
		// The player picks the file of a game that names none
		!app.launch?.executable
	)
		return instance;
	return {
		...instance,
		launch: {
			...instance.launch,
			executable: { ...instance.launch?.executable, [os]: file },
		},
	};
};

/** The library's versions that their apps, still listed, list no more. */
const delistedInstances = (
	apps: ReadonlyMap<string, AppDetails>,
	entries: readonly LibraryEntry[],
): DelistedInstance[] =>
	entries.flatMap((entry) => {
		const app = apps.get(entry.appId);
		return !app ||
			entry.own ||
			app.instances.some(({ version }) => version === entry.instanceId)
			? []
			: [{ appId: app.id, instance: delistedInstance(app, entry) }];
	});

/** The apps with their delisted versions, behind the listed ones. */
const withDelisted = (
	apps: AppDetails[],
	delisted: readonly DelistedInstance[],
): AppDetails[] =>
	delisted.length
		? apps.map((app) => {
				const own = delisted.filter(({ appId }) => appId === app.id);
				return own.length
					? {
							...app,
							instances: [
								...app.instances,
								...own.map(({ instance }) => instance),
							],
						}
					: app;
			})
		: apps;

const findInstance = (apps: readonly AppDetails[], entry: LibraryEntry) => {
	const app = apps.find(({ id }) => id === entry.appId);
	const instance = app?.instances.find(
		({ version }) => version === entry.instanceId,
	);
	return app && instance && { app, instance };
};

/**
 * The entries whose game no registry lists, by name. Hidden ones too: no
 * other page could show them again.
 */
const unlistedEntries = (
	apps: readonly AppDetails[],
	entries: readonly LibraryEntry[],
): LibraryEntry[] =>
	entries
		.filter((entry) => !findInstance(apps, entry))
		.sort((a, b) => compareNames(a.appName, b.appName));

/**
 * What an entry has to remember for when no registry lists its version: its
 * names, the file it starts (none for a game a tool opens) and the instance.
 * Undefined when it is up to date.
 */
const rememberedChange = (
	apps: readonly AppDetails[],
	entry: LibraryEntry,
): Partial<LibraryEntry> | undefined => {
	const found = findInstance(apps, entry);
	if (!found) return undefined;
	const { app, instance } = found;
	const os = entryVariant(entry);
	const next = {
		appName: app.name,
		instanceName: instance.name,
		startFile:
			entry.status === "incomplete" || !os || launchFile(app, instance)
				? undefined
				: instanceExecutable(app, instance, entry, os),
		snapshot: entry.own ? undefined : instanceSnapshot(app, instance),
	};
	const same = Object.entries(next).every(([key, value]) =>
		sameValue(value, entry[key as keyof typeof next]),
	);
	return same ? undefined : next;
};

/** The file an entry starts without its registry, when it is known. */
const unlistedStartFile = (entry: LibraryEntry): string | undefined =>
	entry.status === "incomplete"
		? undefined
		: (entry.startFile ?? entry.executable);

/**
 * An app made up from an entry, for what works on a registry's: starting the
 * game, stopping and uninstalling it.
 */
const unlistedApp = (entry: LibraryEntry): AppDetails => {
	const file = unlistedStartFile(entry);
	const os = entryVariant(entry) ?? "windows";
	return {
		id: entry.appId,
		name: entry.appName,
		assets: { logo: "", background: "", card: "" },
		launch: file ? { executable: { [os]: file } } : undefined,
		instances: [
			{ version: entry.instanceId, name: entry.instanceName, tasks: [] },
		],
	};
};

export type { DelistedInstance };
export {
	delistedInstances,
	instanceSnapshot,
	rememberedChange,
	unlistedApp,
	unlistedEntries,
	unlistedStartFile,
	withDelisted,
};
