import { LauncherError } from "#lib/core/errors.js";
import { later } from "#lib/library/playtime.js";
import { findVersion } from "#lib/library/renamed.js";
import {
	addCollection,
	collectionNamed,
	hasGame,
	type Shelf,
	type ShelfGame,
} from "#lib/library/shelf.js";
import {
	DATA_FORMAT,
	DATA_VERSION,
	type GameData,
	type LauncherData,
	launcherDataSchema,
} from "#schema/launcherData.js";
import type { AppSettings, PlayRecord } from "#schema/library.js";
import type { AppDetails, RegistryDetails } from "#schema/registry.js";

/*
 * Taking the player's data to another computer: a file with the launcher's
 * settings, the registries added, favourites and collections, and each
 * game's play time, presets, mod profiles, name, note and pictures. Importing only adds to what
 * there is, and importing the same file again changes nothing.
 */

const gameData = ({
	playtime,
	played,
	userPresets,
	modProfiles,
	backupOnChange,
	backupOnExit,
	backupKeep,
	customName,
	note,
}: AppSettings): GameData => ({
	playtime,
	played,
	userPresets,
	modProfiles,
	backupOnChange,
	backupOnExit,
	backupKeep,
	customName,
	note,
});

interface DataSources {
	settings: LauncherData["settings"];
	/** Those the player added: the brand's own is there already */
	registries: RegistryDetails[];
	shelf: Shelf;
	games: Record<string, AppSettings>;
	/** The pictures the player gave the games */
	pictures?: Record<string, Pick<GameData, "cover" | "background">>;
}

/** The file's text. */
const writeLauncherData = ({
	settings,
	registries,
	shelf,
	games,
	pictures = {},
}: DataSources): string =>
	JSON.stringify(
		{
			format: DATA_FORMAT,
			version: DATA_VERSION,
			settings,
			// One read from a file on this computer has no address to give
			registries: registries.flatMap(({ name, url }) =>
				url?.toLowerCase().startsWith("https://") ? [{ name, url }] : [],
			),
			shelf,
			games: Object.fromEntries(
				Object.entries(games)
					.map(
						([id, game]) =>
							[id, { ...gameData(game), ...pictures[id] }] as const,
					)
					.filter(([, game]) =>
						Object.values(game).some((value) => value !== undefined),
					),
			),
		},
		null,
		2,
	);

const readLauncherData = (text: string): LauncherData => {
	try {
		return launcherDataSchema.parse(JSON.parse(text));
	} catch (err) {
		console.warn("Not a file with launcher data:", err);
		throw new LauncherError("errors.data.invalid");
	}
};

/**
 * One record of the same play on two computers: the most of each figure, not
 * their sum, so importing twice doesn't count anything twice.
 */
const mostPlayed = (a: PlayRecord | undefined, b: PlayRecord): PlayRecord => {
	if (!a) return b;
	const days = { ...a.days };
	for (const [day, seconds] of Object.entries(b.days ?? {}))
		days[day] = Math.max(days[day] ?? 0, seconds);
	return {
		seconds: Math.max(a.seconds, b.seconds),
		launches: Math.max(a.launches, b.launches),
		lastAt: later(a.lastAt, b.lastAt),
		...(Object.keys(days).length && { days }),
	};
};

const withMissing = <T extends { id: string }>(
	own: T[] | undefined,
	added: T[],
): T[] => [
	...(own ?? []),
	...added.filter((item) => !own?.some(({ id }) => id === item.id)),
];

/**
 * The data by the versions as they are called here: a registry may have
 * renamed them since, or the game may be installed here under an earlier name.
 */
const localGame = (
	app: Pick<AppDetails, "instances"> | undefined,
	game: GameData,
): GameData => {
	if (!app || !game.playtime) return game;
	const playtime: Record<string, PlayRecord> = {};
	for (const [name, record] of Object.entries(game.playtime)) {
		const version = findVersion(app, name)?.version ?? name;
		playtime[version] = mostPlayed(playtime[version], record);
	}
	return { ...game, playtime };
};

/** What a game's imported data changes in its settings. */
const importedGame = (
	own: AppSettings,
	{ playtime, played, userPresets, modProfiles, ...choices }: GameData,
): Partial<AppSettings> => ({
	...(playtime && {
		playtime: {
			...own.playtime,
			...Object.fromEntries(
				Object.entries(playtime).map(([version, record]) => [
					version,
					mostPlayed(own.playtime?.[version], record),
				]),
			),
		},
	}),
	...(played && { played: mostPlayed(own.played, played) }),
	...(userPresets && {
		userPresets: withMissing(own.userPresets, userPresets),
	}),
	...(modProfiles && {
		modProfiles: withMissing(own.modProfiles, modProfiles),
	}),
	// Choices made here stay
	backupOnChange: own.backupOnChange ?? choices.backupOnChange,
	backupOnExit: own.backupOnExit ?? choices.backupOnExit,
	backupKeep: own.backupKeep ?? choices.backupKeep,
	customName: own.customName ?? choices.customName,
	note: own.note ?? choices.note,
});

const withGames = (own: ShelfGame[], added: ShelfGame[]) => {
	const games = [...own];
	for (const game of added) if (!hasGame(games, game)) games.push(game);
	return games;
};

/** The favourites and collections of both; collections match by name. */
const importedShelf = (own: Shelf, added: Shelf): Shelf => {
	let shelf: Shelf = {
		...own,
		favourites: withGames(own.favourites, added.favourites),
	};
	for (const { name, games } of added.collections) {
		const same = collectionNamed(shelf, name);
		shelf = same
			? {
					...shelf,
					collections: shelf.collections.map((collection) =>
						collection === same
							? { ...same, games: withGames(same.games, games) }
							: collection,
					),
				}
			: addCollection(shelf, crypto.randomUUID(), name, games);
	}
	return shelf;
};

export {
	importedGame,
	importedShelf,
	localGame,
	readLauncherData,
	writeLauncherData,
};
