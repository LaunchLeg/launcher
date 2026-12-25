import { matchesQuery, startsWithQuery } from "#lib/library/search.js";

/*
 * What the command palette (Ctrl K) finds: see components/shell/palette.
 */

interface PaletteItem {
	id: string;
	// What it does, as shown: "Launch Portal"
	label: string;
	// The words before the name in it, like "Launch", so that the name can be
	// searched the way names are after them: "launch gta"
	verb?: string;
	// The game it is about, or the setting's group: found by it too
	name?: string;
	group?: string;
	// Shown only once something is typed
	searched?: boolean;
}

// More than this is a search too short to help
const MOST = 12;

/** How well a search finds an item: the lower the better; undefined: it doesn't. */
const rank = (item: PaletteItem, query: string): number | undefined => {
	const { label, verb, name, group } = item;
	if (name) {
		if (startsWithQuery(name, query)) return 0;
		if (matchesQuery(name, query)) return 1;
	}
	// Often the name alone
	if (label !== name) {
		if (startsWithQuery(label, query)) return name ? 1 : 0;
		if (matchesQuery(label, query)) return 2;
	}
	if (!verb && !group) return undefined;
	const [first, ...rest] = query.trim().split(/\s+/);
	if (
		verb &&
		name &&
		rest.length &&
		matchesQuery(verb, first) &&
		matchesQuery(name, rest.join(" "))
	)
		return 1;
	return group && matchesQuery(group, query) ? 3 : undefined;
};

/**
 * The items a search finds, the best first and otherwise in their order.
 * Without one, those worth offering at once.
 */
const findItems = <T extends PaletteItem>(items: T[], query: string): T[] =>
	query.trim()
		? items
				.flatMap((item) => {
					const at = rank(item, query);
					return at === undefined ? [] : [{ item, at }];
				})
				.sort((a, b) => a.at - b.at)
				.slice(0, MOST)
				.map(({ item }) => item)
		: items.filter((item) => !item.searched).slice(0, MOST);

export type { PaletteItem };
export { findItems };
