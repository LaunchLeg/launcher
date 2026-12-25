import { useEffect, useState } from "react";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import BRAND from "#lib/core/brand.js";
import { steamAppIds } from "#lib/instance/steamCopy.js";
import { modFilesRunner } from "#lib/mods/files.js";
import {
	deleteLocalMod,
	fetchLocalMod,
	installLocalMod,
	type LocalModKey,
	usableLocalModsOf,
	withLocalMod,
	withoutLocalMod,
} from "#lib/mods/local.js";
import {
	findSources,
	findUpdates,
	modSourcesOf,
	type SiteRelease,
	siteLocalMod,
	unpacking,
	withNeeds,
} from "#lib/mods/sites/index.js";
import type { LocalMod } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	ModSource,
	Os,
} from "#schema/registry.js";

interface SiteModsOptions {
	modKey: LocalModKey;
	installPath: string;
	// Asks for a mod to be on, applied with the rest of the screen
	turnOn: (mod: LocalMod) => void;
	// Takes a mod's files out of the game folder
	takeOut: (mod: LocalMod) => Promise<void>;
	// Tells the user when the game runs, which has its files locked
	blocked: () => Promise<boolean>;
}

interface Coming {
	source: ModSource;
	release: SiteRelease;
	mod: LocalMod;
}

/** What the mods screen does with the mods of a site. */
const useSiteMods = ({
	modKey,
	installPath,
	turnOn,
	takeOut,
	blocked,
}: SiteModsOptions) => {
	const { appId, instanceId } = modKey;
	const { getEntry, updateEntry } = useLibrary();
	const { enqueue } = useDownload();

	const mods = () => usableLocalModsOf(getEntry(appId, instanceId));
	const record = (mod: LocalMod) =>
		updateEntry(appId, instanceId, (current) => withLocalMod(current, mod));
	const forget = async (mod: LocalMod) => {
		await updateEntry(appId, instanceId, (current) =>
			withoutLocalMod(current, mod.id),
		);
		await deleteLocalMod(modKey, mod);
	};

	// Downloads into the launcher's own folder. One that didn't arrive isn't
	// listed any more, so it can be added again.
	const fetchFiles = async ({ source, release, mod }: Coming) => {
		try {
			await fetchLocalMod(modKey, mod, unpacking(source, release), enqueue);
		} catch (err) {
			await forget(mod);
			throw err;
		}
	};

	// Lists the releases, then fetches them; each is to be turned on once its
	// files are there
	const bring = async (source: ModSource, releases: SiteRelease[]) => {
		const coming: Coming[] = [];
		for (const release of releases)
			coming.push({
				source,
				release,
				mod: await siteLocalMod(source, release),
			});
		for (const { mod } of coming) await record(mod);
		return Promise.all(
			coming.map(async (one) => {
				await fetchFiles(one);
				turnOn(one.mod);
			}),
		);
	};

	const missing = (source: ModSource, release: SiteRelease) =>
		withNeeds(
			source,
			release,
			mods().flatMap(({ origin }) =>
				origin?.site === source.type ? [origin.id] : [],
			),
		);

	/**
	 * Adds a release and what it needs. Resolves once they are listed, with
	 * the downloads still to come.
	 */
	const add = async (source: ModSource, release: SiteRelease) => {
		const releases = await missing(source, release);
		return { done: bring(source, releases) };
	};

	/**
	 * Puts a newer release in the place of a mod: on or off as it was, and at
	 * once. The old one stays until the new one's files are there.
	 */
	const update = async (
		old: LocalMod,
		source: ModSource,
		release: SiteRelease,
	) => {
		const needs = (await missing(source, release)).filter(
			(one) => one !== release,
		);
		await bring(source, needs);
		const next = await siteLocalMod(source, release);
		await record(next);
		await fetchFiles({ source, release, mod: next });
		const current = mods().find((mod) => mod.id === old.id);
		if (!current || (current.enabled && (await blocked()))) {
			await forget(next);
			return;
		}
		let files: string[] = [];
		if (current.enabled) {
			const folder = { appId, instanceId, dir: installPath };
			await modFilesRunner.update(folder, { type: "start", mods: [next.id] });
			try {
				await takeOut(current);
				files = await installLocalMod(modKey, next, installPath);
			} catch (err) {
				// Whatever is left of the old one goes back over it
				await installLocalMod(modKey, current, installPath).catch(() => {});
				await forget(next);
				throw err;
			}
		}
		await updateEntry(appId, instanceId, (entry) => {
			const { localMods } = withoutLocalMod(entry, next.id);
			return {
				localMods: localMods?.map((mod) =>
					(mod as LocalMod).id === old.id
						? { ...next, enabled: current.enabled, files }
						: mod,
				),
				modOrder: entry.modOrder?.map((id) => (id === old.id ? next.id : id)),
			};
		});
		await deleteLocalMod(modKey, old);
	};

	return { add, update };
};

/** The sites players can add mods from here, once the game is found on them. */
const useModSources = (
	app: AppDetails | undefined,
	instance: InstanceDetails | undefined,
	os: Os | undefined,
) => {
	const [found, setFound] = useState<ModSource[]>([]);
	const listed =
		BRAND.customMods && app && instance ? modSourcesOf(app, instance) : [];
	const asked = JSON.stringify([
		listed,
		listed.length && app && instance && os
			? steamAppIds(app, instance, os).all
			: [],
	]);
	useEffect(() => {
		const [sources, appIds] = JSON.parse(asked) as [ModSource[], number[]];
		let stale = false;
		findSources(sources, appIds).then((found) => {
			if (!stale) setFound(found);
		});
		return () => {
			stale = true;
		};
	}, [asked]);
	return found;
};

/** The updates there are for the player's mods, looked for as the screen opens. */
const useSiteUpdates = (mods: LocalMod[], sources: ModSource[]) => {
	const [updates, setUpdates] = useState<Map<string, SiteRelease>>(new Map());
	const asked = JSON.stringify([
		sources,
		mods.flatMap(({ id, origin }) => (origin ? [[id, origin]] : [])),
	]);
	useEffect(() => {
		const [sources, origins] = JSON.parse(asked) as [
			ModSource[],
			[string, LocalMod["origin"]][],
		];
		if (!origins.length) return;
		let stale = false;
		findUpdates(
			origins.map(([id, origin]) => ({ id, origin })),
			sources,
		).then((found) => {
			if (!stale) setUpdates(found);
		});
		return () => {
			stale = true;
		};
	}, [asked]);
	return updates;
};

export type { SiteModsOptions };
export { useModSources, useSiteMods, useSiteUpdates };
