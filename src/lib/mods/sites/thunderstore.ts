import { z } from "zod";
import { LauncherError } from "#lib/core/errors.js";
import { fetchSite, SITE_NAMES, type Site } from "#lib/mods/sites/site.js";
import { readMarkdown } from "#lib/mods/sites/text.js";
import type { ModLayout } from "#schema/library.js";
import type { ModSource } from "#schema/registry.js";

/*
 * Thunderstore (thunderstore.io). A package is named <team>-<name>, and is a
 * zip; which folder its files go to depends on the game's mod loader, which
 * Thunderstore's own list of games says.
 */

type ListedSource = Extract<ModSource, { type: "thunderstore" }>;
// With the game found, see findCommunity
type ThunderstoreSource = ListedSource & { community: string };

const HOST = "https://thunderstore.io";

const listingSchema = z.object({
	next: z.string().nullish(),
	results: z.array(
		z.object({
			namespace: z.string(),
			name: z.string(),
			description: z.string().nullish(),
			icon_url: z.string().nullish(),
			download_count: z.number().nullish(),
		}),
	),
});

const packageSchema = z.object({
	latest: z.object({
		version_number: z.string(),
		dependencies: z.array(z.string()).default([]),
	}),
});

const filtersSchema = z.object({
	package_categories: z.array(z.object({ id: z.string(), name: z.string() })),
});

const versionsSchema = z.array(
	z.object({ version_number: z.string(), datetime_created: z.string() }),
);
const sizeSchema = z.object({ size: z.number() });
const readmeSchema = z.object({ markdown: z.string().nullish() });

const ORDERINGS = {
	popular: "most-downloaded",
	newest: "newest",
	updated: "last-updated",
};

const ruleSchema = z.object({
	route: z.string(),
	defaultFileExtensions: z.array(z.string()).default([]),
	trackingMethod: z.string(),
	isDefaultLocation: z.boolean().default(false),
	get subRoutes() {
		return z.array(ruleSchema).default([]);
	},
});
type InstallRule = z.infer<typeof ruleSchema>;

const ecosystemSchema = z.object({
	games: z.record(z.string(), z.unknown()),
	modloaderPackages: z.array(
		z.object({ packageId: z.string(), rootFolder: z.string() }),
	),
});

const gameSchema = z.object({
	r2modman: z
		.array(
			z.object({
				packageLoader: z.string(),
				installRules: z.array(ruleSchema).default([]),
			}),
		)
		.min(1),
});

// Where a game is sold, in either of the places it is said
const storesSchema = z.object({
	distributions: z
		.array(z.object({ platform: z.string(), identifier: z.string().nullish() }))
		.default([]),
});
const soldSchema = storesSchema.extend({
	r2modman: z.array(storesSchema).nullish(),
});

type Rules = ModLayout["rules"];

const PLACES: Record<string, Rules[number]["place"]> = {
	subdir: "own",
	"subdir-no-flatten": "own-tree",
	state: "shared",
	none: "player",
};

/** The rules, those of folders inside others by their whole path. */
const readRules = (rules: InstallRule[], parent = ""): Rules =>
	rules.flatMap((rule) => {
		const place = PLACES[rule.trackingMethod];
		const route = parent + rule.route;
		return [
			...(place
				? [
						{
							route,
							extensions: rule.defaultFileExtensions,
							place,
							default: rule.isDefaultLocation,
						},
					]
				: []),
			...readRules(rule.subRoutes, `${route}/`),
		];
	});

// MelonLoader since 0.7 looks for mods in folders inside its own, so a
// package keeps the folders it has
const RECURSIVE_MELONLOADER: Rules = [
	{ route: "Mods", extensions: [], place: "own-tree", default: true },
	{ route: "UserData", extensions: [], place: "own", default: false },
];

// Two megabytes, the same for every game: read once
let ecosystem: Promise<z.infer<typeof ecosystemSchema>> | undefined;
const readEcosystem = () => {
	ecosystem ??= fetchSite(
		"thunderstore",
		`${HOST}/api/experimental/schema/dev/latest/`,
		ecosystemSchema,
	).catch((err) => {
		ecosystem = undefined;
		throw err;
	});
	return ecosystem;
};

// The app games without their own on Steam run as: it says nothing of the game
const SPACEWAR = 480;

/**
 * The community of a game by its Steam app ids, the first that has one.
 * Undefined when Thunderstore has none for them.
 */
const findCommunity = async (appIds: number[]): Promise<string | undefined> => {
	const wanted = appIds.filter((id) => id !== SPACEWAR);
	if (!wanted.length) return undefined;
	const communities = new Map<string, string>();
	for (const [community, game] of Object.entries(
		(await readEcosystem()).games,
	)) {
		const sold = soldSchema.safeParse(game);
		if (!sold.success) continue;
		for (const { platform, identifier } of [
			sold.data,
			...(sold.data.r2modman ?? []),
		].flatMap((place) => place.distributions))
			if (platform.startsWith("steam") && identifier)
				communities.set(identifier, community);
	}
	return wanted
		.map((id) => communities.get(String(id)))
		.find((community) => community !== undefined);
};

/** Where the files of a package go, for a game of this community. */
const layout = async (
	{ community, folder }: ThunderstoreSource,
	id: string,
): Promise<ModLayout> => {
	const { games, modloaderPackages } = await readEcosystem();
	const loader = modloaderPackages.find(({ packageId }) => packageId === id);
	const game = gameSchema.safeParse(games[community]);
	const setup = game.success ? game.data.r2modman[0] : undefined;
	const rules =
		setup?.packageLoader === "recursive-melonloader"
			? RECURSIVE_MELONLOADER
			: readRules(setup?.installRules ?? []);
	if (loader) return { name: id, root: loader.rootFolder, rules };
	if (folder) return { name: id, folder, rules: [] };
	if (!rules.length)
		throw new LauncherError(
			"errors.mod_sites.unsupported",
			`No install rules for ${community}`,
			{ site: SITE_NAMES.thunderstore },
		);
	return { name: id, rules };
};

// Team names can have dashes in them, package names can't
const parts = (id: string) => {
	const at = id.lastIndexOf("-");
	return { team: id.slice(0, at), name: id.slice(at + 1) };
};

const thunderstore: Site<ThunderstoreSource> = {
	name: SITE_NAMES.thunderstore,
	search: async (source, { query, page, sort, category }) => {
		const params = new URLSearchParams({
			ordering: ORDERINGS[sort],
			page: String(page),
			...(query && { q: query }),
			...(category && { included_categories: category }),
		});
		const { results, next } = await fetchSite(
			"thunderstore",
			`${HOST}/api/cyberstorm/listing/${source.community}/?${params}`,
			listingSchema,
		);
		return {
			more: !!next,
			mods: results.map((mod) => {
				const id = `${mod.namespace}-${mod.name}`;
				return {
					id,
					name: mod.name.replaceAll("_", " "),
					author: mod.namespace,
					description: mod.description ?? undefined,
					icon: mod.icon_url ?? undefined,
					downloads: mod.download_count ?? undefined,
					page: thunderstore.page(source, id),
				};
			}),
		};
	},
	categories: async ({ community }) =>
		(
			await fetchSite(
				"thunderstore",
				`${HOST}/api/cyberstorm/community/${community}/filters/`,
				filtersSchema,
			)
		).package_categories,
	about: async ({ community }, id) => {
		const { team, name } = parts(id);
		const path = `${encodeURIComponent(team)}/${encodeURIComponent(name)}`;
		const [versions, listing] = await Promise.all([
			fetchSite(
				"thunderstore",
				`${HOST}/api/cyberstorm/package/${path}/versions/`,
				versionsSchema,
			),
			// Only its size is missed without it
			fetchSite(
				"thunderstore",
				`${HOST}/api/cyberstorm/listing/${community}/${path}/`,
				sizeSchema,
			).catch(() => undefined),
		]);
		versions.sort((a, b) =>
			b.datetime_created.localeCompare(a.datetime_created),
		);
		const [newest] = versions;
		const readme =
			newest &&
			(await fetchSite(
				"thunderstore",
				`${HOST}/api/experimental/package/${path}/${encodeURIComponent(newest.version_number)}/readme/`,
				readmeSchema,
			));
		return {
			text: readMarkdown(readme?.markdown ?? ""),
			versions: versions.map((version) => ({
				label: version.version_number,
				date: version.datetime_created,
			})),
			size: listing?.size,
			updated: newest?.datetime_created,
		};
	},
	releases: async (_source, id) => {
		const { team, name } = parts(id);
		const { latest } = await fetchSite(
			"thunderstore",
			`${HOST}/api/experimental/package/${encodeURIComponent(team)}/${encodeURIComponent(name)}/`,
			packageSchema,
		);
		const version = latest.version_number;
		return [
			{
				id,
				version,
				label: version,
				name: name.replaceAll("_", " "),
				url: `${HOST}/package/download/${encodeURIComponent(team)}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/`,
				archive: true,
				// Named with a version; the newest is what works with the rest
				needs: latest.dependencies.map((need) =>
					need.replace(/-\d+\.\d+\.\d+$/, ""),
				),
			},
		];
	},
	page: ({ community }, id) => {
		const { team, name } = parts(id);
		return `${HOST}/c/${community}/p/${encodeURIComponent(team)}/${encodeURIComponent(name)}/`;
	},
	layout,
};

export { findCommunity };
export default thunderstore;
