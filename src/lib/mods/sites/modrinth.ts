import { z } from "zod";
import { fetchSite, SITE_NAMES, type Site } from "#lib/mods/sites/site.js";
import { readMarkdown } from "#lib/mods/sites/text.js";
import type { ModSource } from "#schema/registry.js";

/* Modrinth (modrinth.com): Minecraft's mods, single files for one loader. */

type ModrinthSource = Extract<ModSource, { type: "modrinth" }>;

const API = "https://api.modrinth.com/v2";
const PAGE_SIZE = 20;

const searchSchema = z.object({
	total_hits: z.number(),
	hits: z.array(
		z.object({
			project_id: z.string(),
			title: z.string(),
			author: z.string().optional(),
			description: z.string().optional(),
			icon_url: z.string().nullish(),
			downloads: z.number().optional(),
		}),
	),
});

const versionsSchema = z.array(
	z.object({
		id: z.string(),
		version_number: z.string(),
		date_published: z.string(),
		files: z
			.array(
				z.object({
					url: z.string().startsWith("https://"),
					filename: z.string(),
					primary: z.boolean().default(false),
					size: z.number().optional(),
				}),
			)
			.min(1),
		dependencies: z
			.array(
				z.object({
					project_id: z.string().nullish(),
					dependency_type: z.string(),
				}),
			)
			.default([]),
	}),
);

const projectSchema = z.object({
	title: z.string(),
	body: z.string().default(""),
});

const categoriesSchema = z.array(
	z.object({ name: z.string(), project_type: z.string(), header: z.string() }),
);

const list = (value: string | undefined) => value && JSON.stringify([value]);

/** A mod, and its releases for the game's version and loader, the newest first. */
const readProject = async (
	{ loader, gameVersion }: ModrinthSource,
	id: string,
) => {
	const loaders = list(loader);
	const versions = list(gameVersion);
	const params = new URLSearchParams({
		...(loaders && { loaders }),
		...(versions && { game_versions: versions }),
	});
	const project = `${API}/project/${encodeURIComponent(id)}`;
	const [about, found] = await Promise.all([
		fetchSite("modrinth", project, projectSchema),
		fetchSite("modrinth", `${project}/version?${params}`, versionsSchema),
	]);
	found.sort((a, b) => b.date_published.localeCompare(a.date_published));
	return [about, found] as const;
};

const mainFile = ({ files }: z.infer<typeof versionsSchema>[number]) =>
	files.find((file) => file.primary) ?? files[0];

const modrinth: Site<ModrinthSource> = {
	name: SITE_NAMES.modrinth,
	search: async (source, { query, page, sort, category }) => {
		const facets = [
			["project_type:mod"],
			...(source.loader ? [[`categories:${source.loader}`]] : []),
			...(category ? [[`categories:${category}`]] : []),
			...(source.gameVersion ? [[`versions:${source.gameVersion}`]] : []),
		];
		const offset = (page - 1) * PAGE_SIZE;
		const params = new URLSearchParams({
			query,
			facets: JSON.stringify(facets),
			limit: String(PAGE_SIZE),
			offset: String(offset),
			index: sort === "popular" ? (query ? "relevance" : "downloads") : sort,
		});
		const { hits, total_hits } = await fetchSite(
			"modrinth",
			`${API}/search?${params}`,
			searchSchema,
		);
		return {
			more: offset + hits.length < total_hits && hits.length > 0,
			mods: hits.map((mod) => ({
				id: mod.project_id,
				name: mod.title,
				author: mod.author,
				description: mod.description,
				icon: mod.icon_url ?? undefined,
				downloads: mod.downloads,
				page: modrinth.page(source, mod.project_id),
			})),
		};
	},
	categories: async () =>
		(await fetchSite("modrinth", `${API}/tag/category`, categoriesSchema))
			.filter(
				({ project_type, header }) =>
					project_type === "mod" && header === "categories",
			)
			// "game-mechanics"
			.map(({ name }) => ({
				id: name,
				name: name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " "),
			})),
	about: async (source, id) => {
		const [{ body }, versions] = await readProject(source, id);
		return {
			text: readMarkdown(body),
			versions: versions.map((version) => ({
				label: version.version_number,
				date: version.date_published,
				size: mainFile(version).size,
			})),
			updated: versions[0]?.date_published,
		};
	},
	releases: async (source, id) => {
		const [{ title }, [newest]] = await readProject(source, id);
		if (!newest) return [];
		const file = mainFile(newest);
		return [
			{
				id,
				version: newest.id,
				label: newest.version_number,
				name: title,
				url: file.url,
				file: file.filename,
				archive: false,
				size: file.size,
				needs: newest.dependencies.flatMap(({ project_id, dependency_type }) =>
					dependency_type === "required" && project_id ? [project_id] : [],
				),
			},
		];
	},
	page: (_source, id) => `https://modrinth.com/mod/${encodeURIComponent(id)}`,
	target: ({ folder }) => folder ?? "mods",
};

export default modrinth;
