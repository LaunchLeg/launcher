import { publicRegistryUrl } from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import type { RecentError } from "#lib/core/recentErrors.js";
import { entryVariant } from "#lib/instance/variants.js";
import { usedMods } from "#lib/mods/worked.js";
import type { DownloadItem } from "#schema/download.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type { RegistryDetails } from "#schema/registry.js";

/*
 * What a player saves to a file when they report a problem: the logs, and
 * what the launcher knows about itself. The backend adds the system, leaves
 * out what is private and zips it (system/reports/bundle.rs). Nothing is sent.
 */

/** The most logs that go in (MAX_LOGS in the backend). */
const REPORTED_LOGS = 20;

interface ReportSources {
	language: string;
	settings: Record<string, unknown>;
	registries: RegistryDetails[];
	entries: LibraryEntry[];
	appSettings: Record<string, AppSettings>;
	downloads: DownloadItem[];
	errors: readonly RecentError[];
}

/** The site a registry is from; its whole address may be for one player only. */
const siteOf = (url: string | undefined): string | undefined => {
	try {
		return url ? new URL(url).host || "file" : undefined;
	} catch {
		return "file";
	}
};

/** The names in NAME=value lines: the values can be secrets. */
const variableNames = (env: string | undefined): string[] | undefined => {
	const names = (env ?? "")
		.split("\n")
		.map((line) => line.split("=")[0].trim())
		.filter(Boolean);
	return names.length ? names : undefined;
};

const gameDetails = (
	entry: LibraryEntry,
	{ registries, appSettings }: ReportSources,
) => {
	const found = (registry: RegistryDetails) =>
		registry.apps.find(({ id }) => id === entry.appId);
	const registry =
		registries.find(({ id }) => id === entry.registryId) ??
		registries.find(found);
	const app = registry && found(registry);
	const instance = app?.instances.find(
		({ version }) => version === entry.instanceId,
	);
	const settings = appSettings[entry.appId];
	return {
		game: entry.appName,
		id: entry.appId,
		version: entry.instanceId,
		registry: registry?.name,
		// Its registry doesn't have it any more
		listed: !!instance,
		filesFor: entryVariant(entry),
		status: entry.status,
		folder: entry.installPath,
		file: entry.executable,
		choices: entry.choices,
		lastLaunchedAt: entry.lastLaunchedAt,
		patchesPending: entry.patchesPending,
		// Whether there are any: what they are can be private
		ownArguments: !!(entry.launchArgs || settings?.launchArgs),
		ownVariables: variableNames(
			[settings?.env, entry.env].filter(Boolean).join("\n"),
		),
		proton: entry.protonTool,
		steamRuntime: entry.steamRuntime,
		mods:
			app && instance
				? Object.entries(usedMods(app, instance, entry)).map(
						([id, { name, version }]) => ({ id, name, version }),
					)
				: undefined,
	};
};

/** What the page knows, as it goes into report.json. */
const reportDetails = (sources: ReportSources) => ({
	createdAt: new Date().toISOString(),
	language: sources.language,
	settings: sources.settings,
	registries: sources.registries.map(({ id, name, url, apps }) => ({
		id,
		name,
		site: siteOf(publicRegistryUrl(url)),
		games: apps.length,
	})),
	games: sources.entries.map((entry) => gameDetails(entry, sources)),
	downloads: sources.downloads.map((item) => ({
		folder: item.installDir,
		mod: item.modId,
		status: item.status,
		error: item.error && { key: item.error.key, params: item.error.params },
	})),
	errors: sources.errors,
});

/** The report as a zip, with the logs of those names. */
const buildReport = (
	details: ReturnType<typeof reportDetails>,
	logs: string[],
): Promise<Uint8Array> =>
	invokeCommand<ArrayBuffer>("build_report", { details, logs }).then(
		(bytes) => new Uint8Array(bytes),
	);

export type { ReportSources };
export { buildReport, REPORTED_LOGS, reportDetails };
