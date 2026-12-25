import type { GameDownload, LibraryGame } from "#lib/library/catalog.js";
import { foldName } from "#lib/library/search.js";
import type { AppDetails, RegistryDetails } from "#schema/registry.js";

/*
 * The same game offered by several registries, shown as one. Only the lists
 * are put together: each registry's app stays its own, with its own id,
 * versions, mods, settings and installs. Any registry can name a game like
 * another's, so what is shown as one always says which registry it is from
 * where the user picks or installs it.
 */

/** A game as one registry has it. */
interface GameOffer {
	registryId: string;
	registryName: string;
	app: AppDetails;
}

/** A game in the catalogue, with every registry's app for it. */
interface CatalogGame {
	// Its own among the games, and the same after its registry is removed and
	// added back (see lib/library/shelf)
	key: string;
	// The first registry's app id and name: what it is listed and sorted by
	id: string;
	name: string;
	// At least one, in the registries' order
	offers: GameOffer[];
}

/**
 * What two names of the same game have in common: no case, accents,
 * apostrophes, trademark signs or other punctuation. Empty for a name of
 * only those.
 */
const gameKey = (name: string) =>
	foldName(name)
		.replace(/['’‘`´™®©]/g, "")
		.replace(/&/g, " and ")
		// "Game+" is not "Game"
		.replace(/\+/g, " plus ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();

// Spacewar, Valve's example: many games run as it, and none of them is it
const SPACEWAR = 480;

/** The game's app id on Steam: as given, else the one it runs as. */
const steamIdOf = ({ steamAppId, launch }: AppDetails) => {
	const runsAs = launch?.steam?.appId;
	return steamAppId ?? (runsAs === SPACEWAR ? undefined : runsAs);
};

/**
 * The registries' apps as games, in the order they are first listed. Apps of
 * different registries for the same platform are one game when they have the
 * same Steam app id, or else the same name and not two different ids. Two of
 * the same registry never are, as it lists them apart on purpose.
 */
const groupGames = (
	registries: Pick<RegistryDetails, "id" | "name" | "apps">[],
): CatalogGame[] => {
	const games: CatalogGame[] = [];
	const byKey = new Map<string, CatalogGame>();
	const bySteam = new Map<string, CatalogGame>();
	const steamIds = new Map<CatalogGame, number>();
	// An app id used twice always opens the first app that has it
	const seen = new Set<string>();
	for (const registry of registries) {
		for (const app of registry.apps) {
			if (seen.has(app.id)) continue;
			seen.add(app.id);
			const offer: GameOffer = {
				registryId: registry.id,
				registryName: registry.name,
				app,
			};
			// One title on two platforms is two games
			const name = gameKey(app.name);
			const steamId = steamIdOf(app);
			const platform = app.platform
				? `\u0000${app.platform.toLowerCase()}`
				: "";
			const key = name && `${name}${platform}`;
			const steamKey = steamId && `${steamId}${platform}`;
			const named = key ? byKey.get(key) : undefined;
			const isFree = (game: CatalogGame | undefined) =>
				!!game?.offers.every((o) => o.registryId !== registry.id);
			const keepSteam = (game: CatalogGame) => {
				if (!steamId || !steamKey) return;
				if (!steamIds.has(game)) steamIds.set(game, steamId);
				if (!bySteam.has(steamKey)) bySteam.set(steamKey, game);
			};
			const sameId = steamKey ? bySteam.get(steamKey) : undefined;
			const namedId = named && steamIds.get(named);
			const game = isFree(sameId)
				? sameId
				: isFree(named) && (!namedId || !steamId || namedId === steamId)
					? named
					: undefined;
			if (game) {
				game.offers.push(offer);
				keepSteam(game);
				continue;
			}
			const added = {
				key: key && !named ? key : `id:${app.id}`,
				id: app.id,
				name: app.name,
				offers: [offer],
			};
			games.push(added);
			if (key && !named) byKey.set(key, added);
			keepSteam(added);
		}
	}
	return games;
};

/** What decides which registry's app a game opens. */
interface OfferFacts {
	isPlaying: (appId: string) => boolean;
	isInstalled: (appId: string) => boolean;
	byApp: ReadonlyMap<string, LibraryGame>;
	downloads: ReadonlyMap<string, GameDownload>;
	// The apps with something this machine can run
	playable: ReadonlySet<string>;
}

/**
 * The offer a game's card shows and opens: the one being played, then
 * downloading, installed (the last played first) or in the library, then the
 * first this machine can run, then the first. Of those not in the library, one
 * that `passes` comes before any that does not: with a filter for mods on, the
 * registry that has them.
 */
const preferredOffer = (
	offers: GameOffer[],
	{ isPlaying, isInstalled, byApp, downloads, playable }: OfferFacts,
	passes: (app: AppDetails) => boolean = () => true,
): GameOffer => {
	if (offers.length === 1) return offers[0];
	const standing = ({ app }: GameOffer) => {
		if (isPlaying(app.id)) return 7;
		if (downloads.has(app.id)) return 6;
		if (byApp.has(app.id)) return isInstalled(app.id) ? 5 : 4;
		return (passes(app) ? 2 : 0) + (playable.has(app.id) ? 1 : 0);
	};
	const played = ({ app }: GameOffer) => byApp.get(app.id)?.lastLaunched ?? 0;
	// The sort is stable: equal ones stay in the registries' order
	return [...offers].sort(
		(a, b) => standing(b) - standing(a) || played(b) - played(a),
	)[0];
};

/** The game an app is an offer of. */
const gameOf = (games: CatalogGame[], appId: string) =>
	games.find((game) => game.offers.some((offer) => offer.app.id === appId));

/**
 * The registry names to tell apart the apps of a list, by app id: only those
 * that are listed along with another registry's app for the same game.
 */
const registryLabels = (
	games: CatalogGame[],
	listed: Iterable<string>,
): ReadonlyMap<string, string> => {
	const ids = new Set(listed);
	const labels = new Map<string, string>();
	for (const game of games) {
		if (game.offers.length < 2) continue;
		const shown = game.offers.filter((offer) => ids.has(offer.app.id));
		if (shown.length < 2) continue;
		for (const offer of shown) labels.set(offer.app.id, offer.registryName);
	}
	return labels;
};

export type { CatalogGame, GameOffer, OfferFacts };
export { gameKey, gameOf, groupGames, preferredOffer, registryLabels };
