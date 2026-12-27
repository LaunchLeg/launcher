import type { TagMatch } from "#lib/library/catalog.js";

/**
 * What the Browse page was showing, kept while the launcher runs so that
 * opening a game and coming back finds the list as it was left. Not saved,
 * but for the platform: a new start begins with a clear search.
 */
const browseMemory = {
	query: "",
	hideLibrary: false,
	mods: false,
	playable: false,
	fresh: false,
	// Tags the games must have, all of them or any; none for any
	tags: [] as string[],
	tagMatch: "all" as TagMatch,
	// The platform the games are for; "" for any. Undefined until it is read
	// from the preferences, when the page first opens.
	platform: undefined as string | undefined,
	// Where the list was scrolled to, per registry ("" for all games)
	scroll: new Map<string, number>(),
};

/**
 * What the Library was narrowed to (see FAVOURITES and the like), so it shows
 * at once when the page opens again. Saved in the preferences, and read from
 * them the first time.
 */
const libraryMemory = {
	read: false,
	filter: "",
	platform: "",
	// Not saved: a new start opens the games
	tab: "games" as "games" | "news",
};

export { libraryMemory };
export default browseMemory;
