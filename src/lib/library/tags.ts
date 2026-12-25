import { APP_TAGS, type AppDetails } from "#schema/registry.js";

type KnownTag = (typeof APP_TAGS)[number];

const known = new Set<string>(APP_TAGS);

/** Whether the launcher knows the tag, so it has a translated name. */
const isKnownTag = (tag: string): tag is KnownTag =>
	known.has(tag.toLowerCase());

const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The tags of the apps (a game's registries each list it), each once: known
 * ones in the launcher's order, then the others by name, as first written.
 */
const gameTags = (apps: readonly Pick<AppDetails, "tags">[]): string[] => {
	const tags: string[] = [];
	for (const app of apps)
		for (const tag of app.tags ?? [])
			if (!tags.some((listed) => sameTag(listed, tag)))
				tags.push(isKnownTag(tag) ? tag.toLowerCase() : tag);
	const rank = (tag: string) =>
		isKnownTag(tag) ? APP_TAGS.indexOf(tag) : APP_TAGS.length;
	return tags.sort(
		(a, b) =>
			rank(a) - rank(b) ||
			a.localeCompare(b, undefined, { sensitivity: "base" }),
	);
};

/** Whether any of the apps has the tag, whatever its case. */
const hasTag = (apps: readonly Pick<AppDetails, "tags">[], tag: string) =>
	apps.some((app) => app.tags?.some((listed) => sameTag(listed, tag)));

export type { KnownTag };
export { gameTags, hasTag, isKnownTag, sameTag };
