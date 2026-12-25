import { LauncherError } from "#lib/core/errors.js";
import { newLocalMod } from "#lib/mods/local.js";
import gamebanana from "#lib/mods/sites/gamebanana.js";
import modrinth from "#lib/mods/sites/modrinth.js";
import {
	SITE_NAMES,
	type Site,
	type SiteAbout,
	type SiteCategory,
	type SiteMod,
	type SiteRelease,
	type SiteSearch,
	type SiteSort,
} from "#lib/mods/sites/site.js";
import thunderstore, { findCommunity } from "#lib/mods/sites/thunderstore.js";
import type { LocalMod } from "#schema/library.js";
import {
	type AppDetails,
	forInstance,
	isKnownSource,
	isSafeRelativePath,
	type ModSource,
	type ModSourceType,
} from "#schema/registry.js";

/*
 * Sites players add mods from (the registry's `modSources`). What they add is
 * one of their own mods (lib/mods/local) that remembers where it came from:
 * the site is asked for its files, for what else it needs and for updates.
 */

const SITES = { thunderstore, gamebanana, modrinth };

// Each site only ever gets a source of its own type
const siteOf = (source: ModSource): Site => SITES[source.type] as Site;

/** The sites the registry has for a version of the game. */
const modSourcesOf = (
	app: Pick<AppDetails, "modSources">,
	instance: { version: string },
): ModSource[] =>
	(app.modSources ?? []).filter(forInstance(instance)).filter(isKnownSource);

/**
 * The sources with the game's place on each site known: Thunderstore's is
 * found by the Steam app ids when the registry doesn't name it. A site
 * without the game, or that can't be asked now, is left out.
 */
const findSources = async (
	sources: ModSource[],
	appIds: number[],
): Promise<ModSource[]> => {
	const found = await Promise.all(
		sources.map(async (source) => {
			if (source.type !== "thunderstore" || source.community) return [source];
			const community = await findCommunity(
				source.steamAppId ? [source.steamAppId] : appIds,
			).catch((err) => {
				console.warn("Finding the game on Thunderstore failed:", err);
				return undefined;
			});
			return community ? [{ ...source, community }] : [];
		}),
	);
	return found.flat();
};

const searchSite = (source: ModSource, search: SiteSearch) =>
	siteOf(source).search(source, { ...search, query: search.query.trim() });

const siteCategories = (source: ModSource) => siteOf(source).categories(source);

const siteAbout = (source: ModSource, id: string) =>
	siteOf(source).about(source, id);

const siteReleases = (source: ModSource, id: string) =>
	siteOf(source).releases(source, id);

/** The page of a mod that came from one of the sources. */
const originPage = (
	{ origin }: Pick<LocalMod, "origin">,
	sources: ModSource[],
) => {
	const source = sources.find(({ type }) => type === origin?.site);
	return origin && source && siteOf(source).page(source, origin.id);
};

const siteName = (site: string) => SITE_NAMES[site as ModSourceType] ?? site;

/** Runs `work` over the items, a few at once, and gives the results in order. */
const inBatches = async <T, R>(items: T[], work: (item: T) => Promise<R>) => {
	const results: R[] = [];
	const SIZE = 6;
	for (let at = 0; at < items.length; at += SIZE)
		results.push(...(await Promise.all(items.slice(at, at + SIZE).map(work))));
	return results;
};

// More than the biggest mod packs bring
const MAX_NEEDED = 500;

/**
 * The release with everything it needs that isn't there yet, what others need
 * first. `there`: the ids of the site's mods already added.
 */
const withNeeds = async (
	source: ModSource,
	release: SiteRelease,
	there: string[],
): Promise<SiteRelease[]> => {
	const bundled = source.type === "thunderstore" ? source.bundled : undefined;
	const seen = new Set([release.id, ...there, ...(bundled ?? [])]);
	const all = [release];
	let level = [release];
	while (level.length) {
		const needs = [...new Set(level.flatMap((mod) => mod.needs))].filter(
			(id) => !seen.has(id),
		);
		for (const id of needs) seen.add(id);
		if (all.length + needs.length > MAX_NEEDED)
			throw new LauncherError("errors.mod_sites.too_many");
		const found = await inBatches(needs, (id) => siteReleases(source, id));
		level = found.map((releases, index) => {
			const [first] = releases;
			if (!first)
				throw new LauncherError("errors.mod_sites.need_missing", undefined, {
					name: release.name,
					needed: needs[index],
				});
			return first;
		});
		all.push(...level);
	}
	const byId = new Map(all.map((mod) => [mod.id, mod]));
	const ordered = new Set<SiteRelease>();
	const visited = new Set<string>();
	const visit = (mod: SiteRelease) => {
		// Two may need each other
		if (visited.has(mod.id)) return;
		visited.add(mod.id);
		for (const id of mod.needs) {
			const needed = byId.get(id);
			if (needed) visit(needed);
		}
		ordered.add(mod);
	};
	visit(release);
	return [...ordered];
};

/** The release as a mod of the player's, not downloaded yet and off. */
const siteLocalMod = async (
	source: ModSource,
	release: SiteRelease,
): Promise<LocalMod> => {
	const site = siteOf(source);
	const { url, file, archive, id, version, label } = release;
	return {
		...newLocalMod(
			release.name,
			{
				kind: "url",
				url,
				// A name with folders in it could leave the launcher's own
				...(!archive &&
					file &&
					!/[\\/]/.test(file) &&
					isSafeRelativePath(file) && { file }),
			},
			site.target?.(source),
		),
		origin: { site: source.type, id, version, label },
		...(site.layout && { layout: await site.layout(source, id) }),
	};
};

/** How a release's archive unpacks; undefined for one that is a plain file. */
const unpacking = (source: ModSource, release: SiteRelease) =>
	release.archive
		? { stripRoot: source.type === "gamebanana" && !!source.stripRoot }
		: undefined;

/**
 * The newer release of a mod: the one there is, when it isn't the one added.
 * None when the site has several files, since which one it was replaced with
 * is the player's to say.
 */
const newerRelease = (
	{ origin }: Pick<LocalMod, "origin">,
	releases: SiteRelease[],
): SiteRelease | undefined =>
	releases.length === 1 && releases[0].version !== origin?.version
		? releases[0]
		: undefined;

/** The updates of the player's mods, by mod id. One not found out is left out. */
const findUpdates = async (
	mods: Pick<LocalMod, "id" | "origin">[],
	sources: ModSource[],
): Promise<Map<string, SiteRelease>> => {
	const found = await inBatches(mods, async (mod) => {
		const { origin } = mod;
		const source = sources.find(({ type }) => type === origin?.site);
		if (!origin || !source) return undefined;
		const releases = await siteReleases(source, origin.id).catch(() => []);
		const release = newerRelease(mod, releases);
		return release && ([mod.id, release] as const);
	});
	return new Map(found.filter((update) => update !== undefined));
};

export type { SiteAbout, SiteCategory, SiteMod, SiteRelease, SiteSort };
export {
	findSources,
	findUpdates,
	modSourcesOf,
	newerRelease,
	originPage,
	searchSite,
	siteAbout,
	siteCategories,
	siteLocalMod,
	siteName,
	siteReleases,
	unpacking,
	withNeeds,
};
