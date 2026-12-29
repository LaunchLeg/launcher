import { later } from "#lib/library/playtime.js";
import { foldName } from "#lib/library/search.js";
import type { Collection, Shelf, ShelfGame } from "#lib/library/shelf.js";
import { sameValue } from "#lib/settings/draft.js";
import type { GameData, LauncherData } from "#schema/launcherData.js";
import type { PlayRecord } from "#schema/library.js";

/*
 * Merges what two computers changed since they last had the same data. `base`
 * is that data, as this computer last had it from the cloud: without it,
 * nothing tells a removal from an addition, so everything is kept.
 */

/** Of one value, what changed: here first, else there. */
const mergeValue = <T>(base: T, own: T, remote: T): T =>
	sameValue(own, base) ? remote : own;

/**
 * The items of both lists without those either side removed: those there
 * first, in their order, so that two computers never go on sending each
 * other's back. `merge` makes one of an item both have.
 */
const mergeList = <T>(
	base: T[] | undefined,
	own: T[],
	remote: T[],
	isSame: (a: T, b: T) => boolean,
	merge: (base: T | undefined, own: T, remote: T) => T = (_, __, there) =>
		there,
): T[] => {
	const find = (list: T[] | undefined, item: T) =>
		list?.find((other) => isSame(other, item));
	return [
		...remote.flatMap((item) => {
			const here = find(own, item);
			const before = find(base, item);
			if (here !== undefined) return [merge(before, here, item)];
			return before === undefined ? [item] : [];
		}),
		...own.filter(
			(item) =>
				find(remote, item) === undefined && find(base, item) === undefined,
		),
	];
};

type Values = Record<string, unknown>;

const mergeValues = <T extends Values>(
	base: T | undefined,
	own: T,
	remote: T,
): T => {
	const merged: Values = {};
	for (const key of new Set([...Object.keys(own), ...Object.keys(remote)])) {
		const value = mergeValue(base?.[key], own[key], remote[key]);
		if (value !== undefined) merged[key] = value;
	}
	return merged as T;
};

/**
 * With a base, what was played here since is added to what is there. Without
 * one, both may count the same play: the most of each, as for an import.
 */
const mergeCount = (hasBase: boolean, base = 0, own = 0, remote = 0): number =>
	hasBase ? remote + Math.max(0, own - base) : Math.max(own, remote);

const mergeRecord = (
	hasBase: boolean,
	base: PlayRecord | undefined,
	own: PlayRecord | undefined,
	remote: PlayRecord | undefined,
): PlayRecord => {
	const days: Record<string, number> = {};
	for (const day of new Set([
		...Object.keys(own?.days ?? {}),
		...Object.keys(remote?.days ?? {}),
	]))
		days[day] = mergeCount(
			hasBase,
			base?.days?.[day],
			own?.days?.[day],
			remote?.days?.[day],
		);
	const lastAt = later(own?.lastAt, remote?.lastAt);
	return {
		seconds: mergeCount(hasBase, base?.seconds, own?.seconds, remote?.seconds),
		launches: mergeCount(
			hasBase,
			base?.launches,
			own?.launches,
			remote?.launches,
		),
		...(lastAt && { lastAt }),
		...(Object.keys(days).length && { days }),
	};
};

type Playtime = NonNullable<GameData["playtime"]>;

const mergePlaytime = (
	hasBase: boolean,
	base: Playtime = {},
	own: Playtime = {},
	remote: Playtime = {},
): Playtime =>
	Object.fromEntries(
		[...new Set([...Object.keys(own), ...Object.keys(remote)])].map(
			(version) => [
				version,
				mergeRecord(hasBase, base[version], own[version], remote[version]),
			],
		),
	);

const byId = (a: { id: string }, b: { id: string }) => a.id === b.id;

const mergeGame = (
	hasBase: boolean,
	base: GameData = {},
	own: GameData = {},
	remote: GameData = {},
): GameData => {
	const { playtime: _, modProfiles: __, ...before } = base;
	const { playtime: ownPlaytime, modProfiles: ownProfiles, ...choices } = own;
	const { playtime, modProfiles, ...remoteChoices } = remote;
	const played = mergePlaytime(hasBase, base.playtime, ownPlaytime, playtime);
	const profiles = mergeList(
		base.modProfiles,
		ownProfiles ?? [],
		modProfiles ?? [],
		byId,
		(before, here, there) => mergeValue(before, here, there) ?? here,
	);
	return {
		...mergeValues<Values>(before, choices, remoteChoices),
		...(Object.keys(played).length && { playtime: played }),
		...(profiles.length && { modProfiles: profiles }),
	};
};

const isSameGame = (a: ShelfGame, b: ShelfGame) =>
	a.key === b.key || a.ids.some((id) => b.ids.includes(id));

/** Its ids may differ until it was synced once: then the name tells. */
const isSameCollection = (list: Collection[]) => {
	const ids = new Set(list.map(({ id }) => id));
	return (a: Collection, b: Collection) =>
		a.id === b.id ||
		(!(ids.has(a.id) && ids.has(b.id)) &&
			foldName(a.name) === foldName(b.name));
};

const mergeShelf = (
	base: Shelf | undefined,
	own: Shelf,
	remote: Shelf,
): Shelf => ({
	favourites: mergeList(
		base?.favourites,
		own.favourites,
		remote.favourites,
		isSameGame,
	),
	collections: mergeList(
		base?.collections,
		own.collections,
		remote.collections,
		isSameCollection(remote.collections),
		(before, here, there) => ({
			// The one in the cloud, so every computer ends up with it
			id: there.id,
			name: mergeValue(before?.name, here.name, there.name) ?? here.name,
			games: mergeList(before?.games, here.games, there.games, isSameGame),
		}),
	),
});

const mergeData = (
	base: LauncherData | undefined,
	own: LauncherData,
	remote: LauncherData,
): LauncherData => ({
	format: own.format,
	version: own.version,
	settings: mergeValues(base?.settings, own.settings, remote.settings),
	registries: mergeList(
		base?.registries,
		own.registries,
		remote.registries,
		(a, b) => a.url === b.url,
	),
	shelf: mergeShelf(base?.shelf, own.shelf, remote.shelf),
	games: Object.fromEntries(
		[...new Set([...Object.keys(own.games), ...Object.keys(remote.games)])]
			.map(
				(id) =>
					[
						id,
						mergeGame(!!base, base?.games[id], own.games[id], remote.games[id]),
					] as const,
			)
			.filter(([, game]) => Object.keys(game).length > 0),
	),
});

export { mergeData, mergeRecord };
