import { z } from "zod";
import { fetchSite, SITE_NAMES, type Site } from "#lib/mods/sites/site.js";
import { readHtml } from "#lib/mods/sites/text.js";
import type { ModSource } from "#schema/registry.js";

/*
 * GameBanana (gamebanana.com). A mod has one or more files, which the player
 * picks from, and doesn't say in a way to rely on what it needs or where its
 * files go: the registry names the folder.
 */

type GameBananaSource = Extract<ModSource, { type: "gamebanana" }>;

const API = "https://gamebanana.com/apiv11";

const listSchema = z.object({
	_aMetadata: z.object({ _bIsComplete: z.boolean() }),
	_aRecords: z.array(
		z.object({
			_idRow: z.number(),
			_sName: z.string(),
			_bHasFiles: z.boolean().default(true),
			// "show", or "warn" and "hide" for what isn't for everyone
			_sInitialVisibility: z.string().default("show"),
			_aSubmitter: z.object({ _sName: z.string() }).nullish(),
			_aPreviewMedia: z
				.object({
					_aImages: z
						.array(
							z.object({
								_sBaseUrl: z.string(),
								_sFile: z.string(),
								_sFile220: z.string().optional(),
							}),
						)
						.optional(),
				})
				.nullish()
				.catch(undefined),
		}),
	),
});

const modSchema = z.object({
	_sName: z.string(),
	_aFiles: z
		.array(
			z.object({
				_idRow: z.number(),
				_sFile: z.string(),
				_nFilesize: z.number().optional(),
				_sDownloadUrl: z.string().startsWith("https://gamebanana.com/"),
				_bIsArchived: z.boolean().default(false),
			}),
		)
		.nullish(),
});

const categoriesSchema = z.array(
	z.object({ _idRow: z.number(), _sName: z.string() }),
);

const aboutSchema = z.object({
	_sText: z.string().nullish(),
	_tsDateAdded: z.number().nullish(),
	_tsDateUpdated: z.number().nullish(),
	_aFiles: z
		.array(
			z.object({
				_sFile: z.string(),
				_nFilesize: z.number().optional(),
				_tsDateAdded: z.number().default(0),
			}),
		)
		.nullish(),
});

const LIST_ORDERS = {
	popular: "Generic_MostDownloaded",
	newest: "Generic_Newest",
	updated: "Generic_LatestUpdated",
};
const SEARCH_ORDERS = {
	popular: "best_match",
	newest: "date",
	updated: "udate",
};

const isoDate = (seconds: number | null | undefined) =>
	seconds ? new Date(seconds * 1000).toISOString() : undefined;

const ARCHIVE = /\.(zip|7z|rar)$/i;

const gamebanana: Site<GameBananaSource> = {
	name: SITE_NAMES.gamebanana,
	search: async (source, { query, page, sort, category }) => {
		// Its search looks better than a list does, but not in one category
		const list =
			query && !category
				? `Util/Search/Results?${new URLSearchParams({
						_sModelName: "Mod",
						_sOrder: SEARCH_ORDERS[sort],
						_idGameRow: String(source.game),
						_sSearchString: query,
						_nPage: String(page),
					})}`
				: `Mod/Index?${new URLSearchParams({
						_nPage: String(page),
						_nPerpage: "15",
						_sSort: LIST_ORDERS[sort],
						"_aFilters[Generic_Game]": String(source.game),
						...(category && { "_aFilters[Generic_Category]": category }),
						...(query && {
							// A comma parts the words of the filter
							"_aFilters[Generic_Name]": `contains,${query.replaceAll(",", " ")}`,
						}),
					})}`;
		const { _aMetadata, _aRecords } = await fetchSite(
			"gamebanana",
			`${API}/${list}`,
			listSchema,
		);
		return {
			more: !_aMetadata._bIsComplete,
			mods: _aRecords
				.filter((mod) => mod._bHasFiles && mod._sInitialVisibility === "show")
				.map((mod) => {
					const id = String(mod._idRow);
					const [image] = mod._aPreviewMedia?._aImages ?? [];
					return {
						id,
						name: mod._sName,
						author: mod._aSubmitter?._sName,
						icon:
							image && `${image._sBaseUrl}/${image._sFile220 ?? image._sFile}`,
						page: gamebanana.page(source, id),
					};
				}),
		};
	},
	categories: async ({ game }) =>
		(
			await fetchSite(
				"gamebanana",
				`${API}/Mod/Categories?${new URLSearchParams({
					_idGameRow: String(game),
					_sSort: "a_to_z",
					_bShowEmpty: "false",
				})}`,
				categoriesSchema,
			)
		).map(({ _idRow, _sName }) => ({ id: String(_idRow), name: _sName })),
	about: async (_source, id) => {
		const { _sText, _aFiles, _tsDateUpdated, _tsDateAdded } = await fetchSite(
			"gamebanana",
			`${API}/Mod/${encodeURIComponent(id)}?_csvProperties=_sText,_aFiles,_tsDateUpdated,_tsDateAdded`,
			aboutSchema,
		);
		return {
			text: readHtml(_sText ?? ""),
			versions: (_aFiles ?? [])
				.sort((a, b) => b._tsDateAdded - a._tsDateAdded)
				.map((file) => ({
					label: file._sFile,
					date: isoDate(file._tsDateAdded),
					size: file._nFilesize,
				})),
			updated: isoDate(_tsDateUpdated ?? _tsDateAdded),
		};
	},
	releases: async (_source, id) => {
		const { _sName, _aFiles } = await fetchSite(
			"gamebanana",
			`${API}/Mod/${encodeURIComponent(id)}?_csvProperties=_sName,_aFiles`,
			modSchema,
		);
		return (_aFiles ?? [])
			.filter((file) => !file._bIsArchived)
			.map((file) => ({
				id,
				version: String(file._idRow),
				label: file._sFile,
				name: _sName,
				url: file._sDownloadUrl,
				file: file._sFile,
				archive: ARCHIVE.test(file._sFile),
				size: file._nFilesize,
				needs: [],
			}));
	},
	page: (_source, id) =>
		`https://gamebanana.com/mods/${encodeURIComponent(id)}`,
	target: ({ folder }) => folder,
};

export default gamebanana;
