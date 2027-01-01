import { join } from "@tauri-apps/api/path";
import { invokeCommand } from "#lib/core/errors.js";
import { type GamesFolder, uninstallInstance } from "#lib/instance/dirs.js";
import { isInside } from "#lib/instance/move.js";
import { deleteUnfinished, isUnfinished } from "#lib/instance/unfinished.js";
import { type DownloadItem, isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * What installs left on the disk: first installs that never finished, and
 * folders of games the library has no entry for. Only ever deleted from a list
 * the user picked them from.
 */

interface Leftover {
	path: string;
	// Whose it is: the app's folder goes too once it is empty
	appId?: string;
	// undefined when it can't be measured
	bytes?: number;
	// A first install that never finished, else a folder without an entry
	unfinished: boolean;
	name: string;
}

type LikelyFolder = Required<Pick<Leftover, "path" | "appId" | "name">>;

/** The folders that are a game's, or that a download goes into. */
const usedFolders = (
	entries: readonly LibraryEntry[],
	queue: readonly DownloadItem[],
): string[] => [
	...new Set([
		...entries.map((entry) => entry.installPath),
		...queue.flatMap((item) => [
			item.installDir,
			...(item.moveTo ? [item.moveTo] : []),
		]),
	]),
];

/**
 * Where the launcher itself would put the registries' games: under the games
 * folder, or their tool's. A folder the user picked for a game isn't looked
 * into, as what is in it may be theirs.
 */
const likelyFolders = async (
	apps: readonly AppDetails[],
	storage: string,
	gamesFolderOf: (
		appId: string,
		storage: string,
		instanceId: string,
	) => Promise<GamesFolder | undefined>,
): Promise<LikelyFolder[]> =>
	Promise.all(
		apps.flatMap((app) =>
			app.instances.map(async ({ version, name }) => {
				const games = await gamesFolderOf(app.id, storage, version);
				return {
					path: await join(games?.dir ?? storage, app.id, version),
					appId: app.id,
					name: name && name !== app.name ? `${app.name} · ${name}` : app.name,
				};
			}),
		),
	);

const findLeftovers = async (
	likely: readonly LikelyFolder[],
	entries: LibraryEntry[],
	queue: readonly DownloadItem[],
): Promise<Leftover[]> => {
	const busy = new Set(
		queue
			.filter(isPending)
			.flatMap((item) => [item.installDir, item.moveTo ?? item.installDir]),
	);
	const unfinished = entries.filter(
		(entry) =>
			!entry.own &&
			!busy.has(entry.installPath) &&
			isUnfinished(entries, entry.installPath),
	);
	const [sizes, unlisted] = await Promise.all([
		invokeCommand<(number | null)[]>("folder_sizes", {
			dirs: unfinished.map((entry) => entry.installPath),
		}),
		invokeCommand<{ path: string; bytes: number }[]>("find_leftovers", {
			candidates: likely.map(({ path }) => path),
			keep: usedFolders(entries, queue),
		}),
	]);
	const byPath = new Map(likely.map((folder) => [folder.path, folder]));
	return [
		...unfinished.map((entry, index) => ({
			path: entry.installPath,
			appId: entry.appId,
			bytes: sizes[index] ?? undefined,
			unfinished: true,
			name:
				entry.instanceName && entry.instanceName !== entry.appName
					? `${entry.appName} · ${entry.instanceName}`
					: entry.appName,
		})),
		...unlisted.map(({ path, bytes }) => ({
			path,
			bytes,
			unfinished: false,
			appId: byPath.get(path)?.appId,
			name: byPath.get(path)?.name ?? path,
		})),
	].sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
};

/**
 * Deletes one. The library and the queue as they are now decide: nothing is
 * deleted that a game or a download took since it was listed.
 */
const deleteLeftover = async (
	{ path, appId, unfinished }: Leftover,
	entries: LibraryEntry[],
	queue: readonly DownloadItem[],
	library: Parameters<typeof deleteUnfinished>[2],
): Promise<void> => {
	const inUse = usedFolders(
		unfinished ? [] : entries,
		unfinished ? queue.filter(isPending) : queue,
	);
	if (inUse.some((dir) => isInside(dir, path) || isInside(path, dir))) return;
	if (unfinished) return deleteUnfinished(entries, path, library);
	await uninstallInstance(path, "", { force: true, keep: inUse, appId });
};

export type { Leftover };
export { deleteLeftover, findLeftovers, likelyFolders };
