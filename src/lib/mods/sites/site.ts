import { fetch } from "@tauri-apps/plugin-http";
import type { z } from "zod";
import { LauncherError } from "#lib/core/errors.js";
import type { Block } from "#lib/mods/sites/text.js";
import type { ModLayout } from "#schema/library.js";
import type { ModSource, ModSourceType } from "#schema/registry.js";

/** A mod as a site lists it. */
interface SiteMod {
	id: string;
	name: string;
	author?: string;
	description?: string;
	icon?: string;
	downloads?: number;
	// Its page on the site
	page: string;
}

/** Something of a mod to download. */
interface SiteRelease {
	// The mod's id on the site
	id: string;
	// Which release it is, there
	version: string;
	// The release as shown: a version number or a file's name
	label: string;
	name: string;
	url: string;
	// The file's name, for one that isn't unpacked
	file?: string;
	archive: boolean;
	size?: number;
	// The ids of the mods it needs
	needs: string[];
}

/** The orders a list can be in; "popular" is the best match for a search. */
type SiteSort = "popular" | "newest" | "updated";

interface SiteCategory {
	id: string;
	name: string;
}

interface SiteSearch {
	query: string;
	page: number;
	sort: SiteSort;
	// The id of one of the site's categories
	category?: string;
}

/** What a site says of a mod on its page. */
interface SiteAbout {
	// As its author wrote it (see lib/mods/sites/text)
	text: Block[];
	// The releases there were, the newest first
	versions: { label: string; date?: string; size?: number }[];
	// Of the newest, when the release itself doesn't say
	size?: number;
	updated?: string;
}

interface SitePage {
	mods: SiteMod[];
	more: boolean;
}

interface Site<Source extends ModSource = ModSource> {
	name: string;
	search: (source: Source, search: SiteSearch) => Promise<SitePage>;
	/** What the mods can be narrowed to. */
	categories: (source: Source) => Promise<SiteCategory[]>;
	about: (source: Source, id: string) => Promise<SiteAbout>;
	/**
	 * What of a mod can be added: one release, the newest, or several files
	 * the player picks from.
	 */
	releases: (source: Source, id: string) => Promise<SiteRelease[]>;
	/** The mod's page, to open in the browser. */
	page: (source: Source, id: string) => string;
	/** Where a release's files go; its folder without one. */
	layout?: (source: Source, id: string) => Promise<ModLayout>;
	/** The folder they go into, for a site without layouts. */
	target?: (source: Source) => string | undefined;
}

const SITE_NAMES: Record<ModSourceType, string> = {
	thunderstore: "Thunderstore",
	gamebanana: "GameBanana",
	modrinth: "Modrinth",
};

const TIMEOUT_MS = 30_000;

/** What a site's API answers, checked. */
const fetchSite = async <T extends z.ZodType>(
	site: ModSourceType,
	url: string,
	schema: T,
): Promise<z.infer<T>> => {
	try {
		const response = await fetch(url, {
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`${response.status} for ${url}`);
		return schema.parse(await response.json());
	} catch (err) {
		console.warn(`${SITE_NAMES[site]} could not be read:`, err);
		throw new LauncherError("errors.mod_sites.failed", String(err), {
			site: SITE_NAMES[site],
		});
	}
};

export type {
	Site,
	SiteAbout,
	SiteCategory,
	SiteMod,
	SitePage,
	SiteRelease,
	SiteSearch,
	SiteSort,
};
export { fetchSite, SITE_NAMES };
