import { getTranslations } from "#lib/core/i18n.js";
import { activeWork, workPercent } from "#lib/download/work.js";
import type { CatalogGame } from "#lib/library/groups.js";
import { isForPlatform } from "#lib/library/platforms.js";
import { appPlayed } from "#lib/library/playtime.js";
import {
	foldName,
	matchesQuery,
	matchesTag,
	startsWithQuery,
} from "#lib/library/search.js";
import { hasTag } from "#lib/library/tags.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
	type WorkPhase,
} from "#schema/download.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * What the Library and Browse pages and the sidebar show, worked out from the
 * registries, the library and the download queue. Plain functions, so the
 * pages stay about layout.
 */

// ---------------------------------------------------------------- names ----

/**
 * The name a game sorts by: folded, without a leading "The" or the signs it
 * starts with, so "[Chilla's Art] ..." is under C.
 */
const sortName = (name: string) => {
	const folded = foldName(name);
	const words = folded
		.replace(/^[^\p{L}\p{N}]+/u, "")
		.replace(/^the[^\p{L}\p{N}'’]+(?=[\p{L}\p{N}])/u, "");
	return words || folded;
};

// In the order of the language the launcher shows, not the system's
let collator: { language: string; compare: Intl.Collator["compare"] };
const nameOrder = () => {
	const { language } = getTranslations();
	if (collator?.language !== language)
		collator = { language, compare: new Intl.Collator(language).compare };
	return collator.compare;
};

const compareNames = (a: string, b: string) =>
	nameOrder()(sortName(a), sortName(b));

// The letters the jump index always has; "#" holds names that start otherwise
const INDEX_LETTERS: readonly string[] = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

// Alphabets whose letters it has too, when a name starts with one
const OTHER_LETTER = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

/** The letters of the jump index, for names listed under these. */
const indexLetters = (used: Iterable<string>): string[] => [
	...INDEX_LETTERS,
	...[...used]
		.filter((letter) => !INDEX_LETTERS.includes(letter))
		.sort(nameOrder()),
];

// The index letter of a name as it sorts, see sortName
const letterOf = (sorted: string): string => {
	const first = sorted.charAt(0).toUpperCase();
	return (first >= "A" && first <= "Z") || OTHER_LETTER.test(first)
		? first
		: "#";
};

/** The index letter a name is listed under. */
const indexLetter = (name: string): string => letterOf(sortName(name));

/** Games in groups by their index letter, "#" first, each sorted by name. */
const groupByLetter = <T>(items: T[], nameOf: (item: T) => string) => {
	const groups = new Map<string, { item: T; name: string }[]>();
	for (const item of items) {
		const name = sortName(nameOf(item));
		const letter = letterOf(name);
		const group = groups.get(letter);
		if (group) group.push({ item, name });
		else groups.set(letter, [{ item, name }]);
	}
	const compare = nameOrder();
	return indexLetters(groups.keys()).flatMap((letter) => {
		const group = groups.get(letter);
		return group
			? [
					{
						letter,
						items: group
							.sort((a, b) => compare(a.name, b.name))
							.map(({ item }) => item),
					},
				]
			: [];
	});
};

// -------------------------------------------------------------- library ----

/** A game in the library: one per app, whatever number of its instances is. */
interface LibraryGame {
	app: AppDetails;
	entries: LibraryEntry[];
	// The instance its tile and sidebar row open and launch: the installed one
	// played last, else the first installed in the registry's list, else the
	// first of the library's
	instanceId: string;
	// When any of its instances was last launched (ms), if ever
	lastLaunched?: number;
	// When its first instance was added (ms)
	addedAt: number;
	// Seconds it was played, over all its versions
	playedSeconds: number;
}

const time = (iso: string | undefined) => {
	const ms = iso ? Date.parse(iso) : Number.NaN;
	return Number.isNaN(ms) ? undefined : ms;
};

/**
 * The games in the library, in registry order. An entry counts while its
 * app still offers the instance and the user has not hidden it; an entry
 * is made when a download starts or the files are found, so a game being
 * downloaded is in the library too. `installed` tells whether an entry's
 * files are there, by its status unless given.
 */
const libraryGames = (
	apps: AppDetails[],
	entries: LibraryEntry[],
	settings: Record<string, AppSettings> = {},
	installed = (entry: LibraryEntry) => entry.status !== "incomplete",
): LibraryGame[] =>
	apps.flatMap((app) => {
		const own = entries.filter(
			(entry) =>
				entry.appId === app.id &&
				!entry.hidden &&
				app.instances.some((instance) => instance.version === entry.instanceId),
		);
		if (!own.length) return [];
		// The app's own record is there also when the version it was played in
		// has been uninstalled
		const launched = [
			appPlayed(settings[app.id])?.lastAt,
			...own.map((entry) => entry.lastLaunchedAt),
		].flatMap((at) => time(at) ?? []);
		const added = own.map((entry) => time(entry.addedAt) ?? 0);
		// In the registry's order, one the registry hides last
		const [opened] = app.instances
			.flatMap(({ version, hidden }) => {
				const entry = own.find((e) => e.instanceId === version);
				if (!entry) return [];
				const ready = installed(entry);
				const played = ready ? (time(entry.lastLaunchedAt) ?? 0) : 0;
				return [{ version, hidden: !!hidden, ready, played }];
			})
			.sort(
				(a, b) =>
					Number(b.ready) - Number(a.ready) ||
					b.played - a.played ||
					Number(a.hidden) - Number(b.hidden),
			);
		return [
			{
				app,
				entries: own,
				instanceId: opened.version,
				lastLaunched: launched.length ? Math.max(...launched) : undefined,
				addedAt: Math.min(...added),
				playedSeconds: appPlayed(settings[app.id])?.seconds ?? 0,
			},
		];
	});

type LibrarySort = "played" | "time" | "name" | "added" | "size";

/** What a game takes on disk, over its versions, by their folders' sizes. */
const gameSize = (game: LibraryGame, sizes: ReadonlyMap<string, number>) =>
	[...new Set(game.entries.map((entry) => entry.installPath))].reduce(
		(sum, dir) => sum + (sizes.get(dir) ?? 0),
		0,
	);

/** The games in order; `sizes` (by folder) are only needed for "size". */
const sortLibrary = (
	games: LibraryGame[],
	sort: LibrarySort,
	sizes: ReadonlyMap<string, number> = new Map(),
) =>
	[...games].sort((a, b) => {
		if (sort === "size")
			return (
				gameSize(b, sizes) - gameSize(a, sizes) ||
				compareNames(a.app.name, b.app.name)
			);
		if (sort === "added")
			return b.addedAt - a.addedAt || compareNames(a.app.name, b.app.name);
		if (sort === "time")
			return (
				b.playedSeconds - a.playedSeconds ||
				compareNames(a.app.name, b.app.name)
			);
		if (sort === "played")
			return (
				(b.lastLaunched ?? -1) - (a.lastLaunched ?? -1) ||
				compareNames(a.app.name, b.app.name)
			);
		return compareNames(a.app.name, b.app.name);
	});

/**
 * The game a launcher without a Library opens on (BRAND_LAYOUT versions or
 * game): the one played last, else the first in the library, else the
 * registry's first.
 */
const openingApp = (
	apps: AppDetails[],
	games: LibraryGame[],
): AppDetails | undefined =>
	(sortLibrary(games, "played").find((game) => game.lastLaunched) ?? games[0])
		?.app ?? apps[0];

// ------------------------------------------------------------ downloads ----

/** What is downloading for a game, over all its instances. */
interface GameDownload {
	// Done so far, 0 to 100; undefined while no size is known yet
	percent?: number;
	// Nothing of it has started yet
	queued: boolean;
	// An installed game on its way to another folder, not a download
	moving?: boolean;
	// What its files go through now, when nothing of it is downloading;
	// `percent` is then how far that is
	phase?: WorkPhase;
}

const isTransferring = (item: DownloadItem) =>
	item.status === DownloadStatus.Downloading && !item.work;

/**
 * Downloads per app id. Queue items carry no app, so they are matched to
 * library entries by instance and folder, as the game page does.
 */
const gameDownloads = (
	items: DownloadItem[],
	entries: LibraryEntry[],
): Map<string, GameDownload> => {
	const byApp = new Map<string, DownloadItem[]>();
	for (const item of items) {
		if (!isPending(item)) continue;
		const entry = entries.find(
			(e) =>
				e.instanceId === item.instanceId && e.installPath === item.installDir,
		);
		// A patch run on a game that was installed, as at launch, is not
		// downloading it
		if (!entry || (item.patch && entry.status === "installed")) continue;
		const list = byApp.get(entry.appId);
		if (list) list.push(item);
		else byApp.set(entry.appId, [item]);
	}
	const result = new Map<string, GameDownload>();
	for (const [appId, list] of byApp) {
		const total = list.reduce((sum, i) => sum + i.total.size, 0);
		const done = list.reduce((sum, i) => sum + i.progress.size, 0);
		// Unpacking, checking and patching come between downloads
		const work = list.some(isTransferring)
			? undefined
			: list.map(activeWork).find((work) => !!work);
		const percent = work
			? workPercent(work)
			: total > 0
				? Math.min(100, (done / total) * 100)
				: undefined;
		result.set(appId, {
			percent: percent === undefined ? undefined : Math.floor(percent),
			phase: work?.phase,
			queued: list.every((i) => i.status === DownloadStatus.Queued),
			moving: list.every((i) => !!i.moveTo) || undefined,
		});
	}
	return result;
};

/** How far the whole queue is, 0 to 100; undefined when nothing is in it. */
const queuePercent = (items: DownloadItem[]) => {
	const pending = items.filter(isPending);
	if (!pending.length) return undefined;
	const total = pending.reduce((sum, i) => sum + i.total.size, 0);
	const done = pending.reduce((sum, i) => sum + i.progress.size, 0);
	return total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
};

// --------------------------------------------------------------- browse ----

type BrowseSort = "name" | "registry" | "released";

// Several tags: games with every one of them, or with any of them
type TagMatch = "all" | "any";

interface CatalogFilter {
	query: string;
	// Leave out games that are in the library
	hideLibrary: boolean;
	// Only games with mods
	mods: boolean;
	// Only games with something this machine can run
	playable: boolean;
	// Only games with these tags in any registry; none for any
	tags: readonly string[];
	tagMatch: TagMatch;
	// Only games for this platform, "pc" for those without one; "" for any
	platform: string;
	// Only games that are new, or have a new version
	fresh: boolean;
}

interface CatalogFacts {
	inLibrary: ReadonlySet<string>;
	playable: ReadonlySet<string>;
	// By app id, see lib/library/fresh
	fresh: Readonly<Record<string, unknown>>;
}

/**
 * Whether a registry's app for a game passes the filters about the app itself.
 * The card of a game that is not in the library opens one that does.
 */
const offerPasses = (
	app: AppDetails,
	filter: CatalogFilter,
	facts: CatalogFacts,
) =>
	(!filter.mods || (app.mods?.length ?? 0) > 0) &&
	(!filter.playable || facts.playable.has(app.id));

/** Whether a search finds a game: by its name, or by a tag, as it is shown or written. */
const matchesGame = (
	{ name, tags = [] }: Pick<AppDetails, "name" | "tags">,
	query: string,
	tagName = (tag: string) => tag,
) =>
	matchesQuery(name, query) ||
	matchesTag(tags, query) ||
	matchesTag(tags.map(tagName), query);

/**
 * A game is found by any of its registries' names for it, has the tags of
 * all of them, and is in the library when any of its apps is.
 */
const filterCatalog = (
	games: CatalogGame[],
	filter: CatalogFilter,
	facts: CatalogFacts,
	tagName?: (tag: string) => string,
) =>
	games.filter(
		({ offers }) =>
			offers.some(({ app }) => matchesGame(app, filter.query, tagName)) &&
			!(
				filter.hideLibrary &&
				offers.some(({ app }) => facts.inLibrary.has(app.id))
			) &&
			(!filter.fresh ||
				offers.some(({ app }) => Object.hasOwn(facts.fresh, app.id))) &&
			offers.some(({ app }) => isForPlatform(app.platform, filter.platform)) &&
			hasTags(
				offers.map(({ app }) => app),
				filter.tags,
				filter.tagMatch,
			) &&
			offers.some(({ app }) => offerPasses(app, filter, facts)),
	);

/** Whether the apps of a game have the tags, all of them or any. */
const hasTags = (
	apps: readonly Pick<AppDetails, "tags">[],
	tags: readonly string[],
	match: TagMatch,
) =>
	tags.length === 0 ||
	(match === "any"
		? tags.some((tag) => hasTag(apps, tag))
		: tags.every((tag) => hasTag(apps, tag)));

/**
 * How many of the games have each tag, by its lowercase spelling: a game
 * counts once however many of its registries list the tag.
 */
const countTags = (games: readonly CatalogGame[]) => {
	const counts = new Map<string, number>();
	for (const { offers } of games) {
		const seen = new Set<string>();
		for (const { app } of offers)
			for (const tag of app.tags ?? []) seen.add(tag.toLowerCase());
		for (const tag of seen) counts.set(tag, (counts.get(tag) ?? 0) + 1);
	}
	return counts;
};

/** When a game came out, by the first of its registries that says. */
const releaseDate = ({ offers }: CatalogGame): string | undefined =>
	offers.find(({ app }) => app.releasedAt)?.app.releasedAt;

/**
 * A search lists games whose name starts with it first, then those with it
 * elsewhere in the name, then those found by a tag, each by name; the registry
 * order keeps the games as the registries list them, and the release order has
 * the newest first and those without a date last.
 */
const sortCatalog = (games: CatalogGame[], sort: BrowseSort, query: string) => {
	if (sort === "registry" && !query.trim()) return games;
	const compare = nameOrder();
	const rankOf = ({ name, offers }: CatalogGame, sorted: string) => {
		if (!query.trim()) return 0;
		if (startsWithQuery(name, query) || startsWithQuery(sorted, query))
			return 0;
		return offers.some(({ app }) => matchesQuery(app.name, query)) ? 1 : 2;
	};
	const released = (game: CatalogGame) =>
		sort === "released" ? (releaseDate(game) ?? "") : "";
	// Worked out once per game rather than per comparison: a registry can
	// list thousands
	return games
		.map((game) => {
			const name = sortName(game.name);
			return {
				game,
				name,
				rank: rankOf(game, name),
				date: released(game),
			};
		})
		.sort(
			(a, b) =>
				a.rank - b.rank ||
				b.date.localeCompare(a.date) ||
				compare(a.name, b.name),
		)
		.map(({ game }) => game);
};

export type {
	BrowseSort,
	CatalogFacts,
	CatalogFilter,
	GameDownload,
	LibraryGame,
	LibrarySort,
	TagMatch,
};
export {
	compareNames,
	countTags,
	filterCatalog,
	gameDownloads,
	gameSize,
	groupByLetter,
	indexLetter,
	indexLetters,
	libraryGames,
	matchesGame,
	offerPasses,
	openingApp,
	queuePercent,
	releaseDate,
	sortCatalog,
	sortLibrary,
	sortName,
};
