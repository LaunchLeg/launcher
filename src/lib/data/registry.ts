import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { appConfigDir, join } from "@tauri-apps/api/path";
import {
	exists,
	mkdir,
	readDir,
	readTextFile,
	remove,
} from "@tauri-apps/plugin-fs";
import BRAND, { publicRegistryUrl } from "#lib/core/brand.js";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { writeLibraryFile } from "#lib/data/library.js";
import {
	type Installed,
	instanceAssetKey,
	isRemoteUrl,
	type KeptAssets,
	wantedAssets,
} from "#lib/data/registryAssets.js";
import { looksUp, resolveChecksums } from "#lib/download/checksums.js";
import {
	type RegistryDetails,
	readRegistry,
	withKeptEntries,
} from "#schema/registry.js";

const REGISTRY_DIR = await join(await appConfigDir(), "registries");

/**
 * Where the built-in registry (BRAND_REGISTRY) is read from: a file the app
 * ships, like /launchleg/registry.json, or a hosted registry's https address. It is
 * fetched and kept like any other registry, but can't be removed.
 */
const BUILTIN_REGISTRY_URL = BRAND.registry;

const isBuiltinRegistry = (registry: Pick<RegistryDetails, "url">) =>
	registry.url === BUILTIN_REGISTRY_URL;

/**
 * A hosted registry's JSON, at an https:// or a plain http:// address, read
 * by the backend (src-tauri/src/registry/fetch.rs): its server needs no CORS
 * headers, and the page's own HTTP access stays https only. With the `etag`
 * of the copy that is kept, there is no body while that is still current.
 */
const fetchRemoteText = (
	url: string,
	etag?: string,
): Promise<{ body?: string | null; etag?: string | null }> =>
	invokeCommand("fetch_registry", { url, etag });

/**
 * A file the app ships, by its address in the page: /launchleg/registry.json.
 * Plain names only, so it never leads to another server.
 */
const isShippedFile = (url: string): boolean =>
	/^(\/[\w.-]+)+\.json$/i.test(url);

/** Whether a registry is read over plain http, which anyone on the way can change */
const isInsecureRegistryUrl = (url: string): boolean =>
	url.trim().toLowerCase().startsWith("http://");

/** A registry's own JSON; what only the launcher sets there is left out. */
const readSourceBody = (body: unknown) =>
	readRegistry(
		body && typeof body === "object" ? { ...body, skipped: undefined } : body,
	);

/** A registry as its source has it now. */
interface RegistryRead {
	// None when the kept copy, by its etag, is still current
	registry?: RegistryDetails;
	// What the server calls this copy, to ask with the next time
	etag?: string;
}

/**
 * Reads a registry: a hosted one through the backend, see fetchRemoteText;
 * one the app ships, like /launchleg/registry.json, from the page's own server.
 * Throws a LauncherError saying what is wrong: the server can't be reached or
 * refuses, or what it serves is not a registry.
 */
const readHosted = async (
	url: string,
	known?: string,
): Promise<RegistryRead> => {
	let text: string;
	let etag: string | undefined;
	if (!isShippedFile(url)) {
		const fetched = await fetchRemoteText(url, known);
		etag = fetched.etag ?? undefined;
		if (typeof fetched.body !== "string") return { etag };
		text = fetched.body;
	} else {
		const response = await fetch(url);
		if (!response.ok)
			throw new LauncherError("errors.fetch_registry.status", undefined, {
				status: response.status,
			});
		text = await response.text();
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new LauncherError("errors.registry.url_not_json");
	}
	const { registry: registryData, error } = readSourceBody(body);
	if (!registryData)
		throw new LauncherError("errors.registry.url_invalid", undefined, {
			detail: error,
		});
	registryData.url = url;
	// Only one the user picked from disk is read from a file
	delete registryData.path;
	return { registry: registryData, etag };
};

/** Reads a registry from its address, whatever copy of it is kept. */
const fetchRegistry = async (url: string): Promise<RegistryDetails> => {
	const { registry } = await readHosted(url);
	// Only an answer to an etag comes without one
	if (!registry) throw new LauncherError("errors.fetch_registry.failed");
	return registry;
};

/** Whether a hosted registry only couldn't be reached, as when offline. */
const isUnreachable = (error: unknown): boolean =>
	error instanceof LauncherError &&
	error.key === "errors.fetch_registry.failed";

/**
 * Reads a registry from a JSON file on disk, one the user picked with the
 * file dialog or typed the path of (see readTypedRegistry): the app may read
 * that file (and persisted-scope keeps that across restarts), but no other
 * file next to it. Throws a
 * LauncherError saying what is wrong, so the user can fix the file.
 */
const readRegistryFile = async (path: string): Promise<RegistryDetails> => {
	let found: boolean;
	try {
		found = await exists(path);
	} catch {
		// Outside what the app may read
		throw new LauncherError("errors.registry.file_unreadable", undefined, {
			path,
		});
	}
	if (!found)
		throw new LauncherError("errors.registry.file_missing", undefined, {
			path,
		});
	let body: unknown;
	try {
		body = JSON.parse(await readTextFile(path));
	} catch (error) {
		throw new LauncherError(
			error instanceof SyntaxError
				? "errors.registry.file_not_json"
				: "errors.registry.file_unreadable",
			undefined,
			{ path },
		);
	}
	const { registry: registryData, error } = readSourceBody(body);
	if (!registryData)
		throw new LauncherError("errors.registry.file_invalid", undefined, {
			path,
			detail: error,
		});
	registryData.path = path;
	delete registryData.url;
	return registryData;
};

/** A path on this computer, also as Explorer copies it, in quotes. */
const LOCAL_PATH = /^["']?([a-z]:[\\/]|\\\\|\/|~\/|file:)/i;

/**
 * Reads a registry from what the user typed: a web address, the path of a
 * file on disk, or the address of a file the app ships. On Linux the last two
 * look the same (/launchleg/registry.json): the file on disk is taken when
 * there is one.
 */
const readTypedRegistry = async (typed: string): Promise<RegistryDetails> => {
	const text = typed.trim();
	if (!LOCAL_PATH.test(text)) return fetchRegistry(text);
	let path: string;
	try {
		path = await invokeCommand<string>("allow_registry_file", { path: text });
	} catch (error) {
		const missing =
			error instanceof LauncherError && error.key === "errors.registry.no_file";
		if (!missing || !isShippedFile(text)) throw error;
		try {
			return await fetchRegistry(text);
		} catch (shipped) {
			// The app's own server answers with a page for what it doesn't have
			const absent =
				shipped instanceof LauncherError &&
				(shipped.key === "errors.fetch_registry.status" ||
					shipped.key === "errors.registry.url_not_json");
			throw absent ? error : shipped;
		}
	}
	return readRegistryFile(path);
};

/**
 * Reads a registry again from where it came from: its file or its URL, the
 * latter only when it is not what `etag` stands for. Null without either.
 */
const rereadRegistry = async (
	registry: Pick<RegistryDetails, "url" | "path">,
	etag?: string,
): Promise<RegistryRead | null> => {
	if (registry.path) return { registry: await readRegistryFile(registry.path) };
	if (registry.url) return readHosted(registry.url, etag);
	return null;
};

/**
 * Keeps the images of the games installed from `registry` and removes the
 * rest (an uninstalled game's), see registryAssets.ts and
 * src-tauri/src/registry/assets.rs. Returns the kept files' addresses; an
 * image that couldn't be fetched, with no copy kept before, has none and
 * loads from its server. `ask` says which images the servers are asked for:
 * none, so it never waits on the network, those with no copy, or all, whether
 * they changed. A changed one gets a new file name, so the webview doesn't show
 * its cached copy.
 */
const keepInstalledAssets = async (
	registry: RegistryDetails,
	installed: Installed,
	ask: "nothing" | "missing" | "all",
): Promise<KeptAssets> => {
	const paths = await invoke<KeptAssets>("sync_assets", {
		registryId: registry.id,
		wanted: wantedAssets(registry, installed),
		ask,
	});
	return Object.fromEntries(
		Object.entries(paths).map(([appId, files]) => [
			appId,
			Object.fromEntries(
				Object.entries(files).map(([key, path]) => [key, convertFileSrc(path)]),
			),
		]),
	);
};

const registryFile = (registryId: string) =>
	join(REGISTRY_DIR, registryId, "registry.json");

// Where a registry is read from, kept next to its saved copy: a copy that
// can't be read any more is fetched again from there (see recoverRegistry)
const sourceFile = (registryId: string) =>
	join(REGISTRY_DIR, registryId, "source.json");

// When a registry was last read from its source, whether or not that brought
// anything new
const refreshedFile = (registryId: string) =>
	join(REGISTRY_DIR, registryId, "refreshed.json");

/** Whether a registry is read from outside the app, so it can be out of date. */
const isRefreshed = ({ url, path }: Pick<RegistryDetails, "url" | "path">) =>
	!!path || (!!url && isRemoteUrl(url));

/** When a registry was last read from its source (ms), and the copy's etag. */
interface Refreshed {
	at: number;
	etag?: string;
}

/**
 * Keeps when a registry was read from its source. The etag is kept for this
 * version of the launcher: another may read more from the same JSON than the
 * saved copy holds.
 */
const saveRefreshed = async (
	registryId: string,
	{ at, etag }: Refreshed,
): Promise<void> =>
	writeRegistryFile(await refreshedFile(registryId), {
		at: new Date(at).toISOString(),
		...(etag && { etag, launcher: await getVersion() }),
	});

const loadRefreshed = async (
	registryId: string,
): Promise<Refreshed | undefined> => {
	try {
		const path = await refreshedFile(registryId);
		if (!(await exists(path))) return undefined;
		const saved = JSON.parse(await readTextFile(path));
		const at = Date.parse(saved?.at);
		if (Number.isNaN(at)) return undefined;
		// While developing, the format changes without the version
		const current =
			typeof saved.etag === "string" &&
			import.meta.env.MODE !== "development" &&
			saved.launcher === (await getVersion());
		return { at, etag: current ? saved.etag : undefined };
	} catch {
		return undefined;
	}
};

// The last write of each file, which the next one waits for: a refresh and an
// add may save the same registry at once
const writes = new Map<string, Promise<void>>();

/**
 * Writes one of a registry's files, whole or not at all. One that holds the
 * same already is left alone: most refreshes bring nothing new.
 */
const writeRegistryFile = (path: string, data: unknown): Promise<void> => {
	const write = (writes.get(path) ?? Promise.resolve())
		.catch(() => {})
		.then(() => writeChanged(path, data))
		.finally(() => {
			if (writes.get(path) === write) writes.delete(path);
		});
	writes.set(path, write);
	return write;
};

const writeChanged = async (path: string, data: unknown): Promise<void> => {
	if (await exists(path)) {
		const saved = await readTextFile(path).catch(() => undefined);
		if (saved === JSON.stringify(data, null, 2)) return;
	}
	await writeLibraryFile(path, data);
};

const saveRegistryFiles = async (registry: RegistryDetails): Promise<void> => {
	const { url, path } = registry;
	// Only helps once the copy is damaged: the registry is saved without it too
	await writeRegistryFile(await sourceFile(registry.id), { url, path }).catch(
		(err) => console.warn("Saving where a registry is from failed:", err),
	);
	await writeRegistryFile(await registryFile(registry.id), registry);
};

/**
 * Saves a registry with what is known of its downloads (checksums, releases)
 * from `previous`, its saved copy when not given. A game that was left out for
 * a mistake stays as that copy has it, when both are from the same place.
 * Never waits on the network: lookUpRegistry asks for what is new.
 */
const addRegistry = async (
	registry: RegistryDetails,
	previous?: RegistryDetails,
): Promise<RegistryDetails> => {
	const registryFolder = await join(REGISTRY_DIR, registry.id);
	if (!(await exists(registryFolder)))
		await mkdir(registryFolder, { recursive: true });

	const before = previous ?? (await loadRegistry(registry.id));
	const sameSource =
		before?.url === registry.url && before?.path === registry.path;
	const registryData = sameSource
		? withKeptEntries(registry, before)
		: registry;
	await resolveChecksums(registryData, before, false);

	await saveRegistryFiles(registryData);
	return registryData;
};

/**
 * A copy of the registry with its checksum URLs, releases, builds and requests
 * looked up. That can take long, so the registry shows without it first; a
 * download started meanwhile looks up its own. Null when it has none of them.
 */
const lookUpRegistry = async (
	registry: RegistryDetails,
): Promise<RegistryDetails | null> => {
	if (!looksUp(registry)) return null;
	const found = structuredClone(registry);
	await resolveChecksums(found, registry, true);
	return found;
};

/**
 * Registries saved by older builds hold the addresses of kept images in place
 * of the images' own. Puts back the address each was fetched from, which the
 * image's record (<key>.json) holds, so images are kept only while their
 * game is installed. Without a record the saved address points at the same
 * file in this registry's folder, which moves with the app's folders
 * (src-tauri/src/system/app_dirs.rs). Whether any address was put back.
 */
const restoreAssetUrls = async (
	registry: RegistryDetails,
): Promise<boolean> => {
	const prefix = convertFileSrc("");
	let restored = false;
	const restore = async (assetUrl: string, appId: string, key: string) => {
		if (!assetUrl.startsWith(prefix)) return assetUrl;
		const folder = await join(REGISTRY_DIR, registry.id, "assets", appId);
		try {
			const record = JSON.parse(
				await readTextFile(await join(folder, `${key}.json`)),
			);
			if (typeof record?.url === "string" && isRemoteUrl(record.url)) {
				restored = true;
				return record.url as string;
			}
		} catch {
			// No record: the file itself, below
		}
		const fileName = decodeURIComponent(assetUrl.slice(prefix.length))
			.split(/[\\/]/)
			.pop();
		if (!fileName) return assetUrl;
		return convertFileSrc(await join(folder, fileName));
	};
	for (const appDetails of registry.apps) {
		for (const assetKey of Object.keys(appDetails.assets) as Array<
			keyof typeof appDetails.assets
		>) {
			const assetUrl = appDetails.assets[assetKey];
			if (assetUrl)
				appDetails.assets[assetKey] = await restore(
					assetUrl,
					appDetails.id,
					assetKey,
				);
		}
		for (const instance of appDetails.instances) {
			if (instance.assets?.background)
				instance.assets.background = await restore(
					instance.assets.background,
					appDetails.id,
					instanceAssetKey(instance.version, "background"),
				);
		}
	}
	return restored;
};

const loadRegistry = async (
	registryId: string,
): Promise<RegistryDetails | null> => {
	try {
		const registryPath = await registryFile(registryId);
		if (!(await exists(registryPath))) return null;
		const content = await readTextFile(registryPath);
		const { registry, error } = readRegistry(JSON.parse(content));
		if (!registry) throw new Error(error);
		// Saved at once: an uninstalled game's records go with its images, so
		// they couldn't put the addresses back again
		if (await restoreAssetUrls(registry)) await saveRegistryFiles(registry);
		return registry;
	} catch (error) {
		console.error(`Failed to load registry "${registryId}":`, error);
		return null;
	}
};

/** Where a saved registry came from, by one of its files */
const readSource = async (
	path: string,
): Promise<Pick<RegistryDetails, "url" | "path"> | undefined> => {
	try {
		const saved: unknown = JSON.parse(await readTextFile(path));
		if (!saved || typeof saved !== "object") return undefined;
		const source = saved as Record<string, unknown>;
		const text = (value: unknown) =>
			typeof value === "string" ? value : undefined;
		const found = { url: text(source.url), path: text(source.path) };
		return found.url || found.path ? found : undefined;
	} catch {
		return undefined;
	}
};

/**
 * A saved registry that can't be read (its file is damaged) or no longer fits
 * the format (one saved by an older build, say) read again from where it came
 * from, its URL or its file, and saved in place of the old copy. Null when
 * that fails too: the old copy stays on disk for the next try, as when
 * offline.
 */
const recoverRegistry = async (
	registryId: string,
): Promise<RegistryDetails | null> => {
	try {
		const source =
			(await readSource(await registryFile(registryId))) ??
			(await readSource(await sourceFile(registryId)));
		const fresh = source && (await rereadRegistry(source))?.registry;
		if (!fresh || fresh.id !== registryId) return null;
		// Its checksum URLs are fetched by the next refresh
		return await addRegistry(fresh);
	} catch (error) {
		console.error(`Failed to read registry "${registryId}" again:`, error);
		return null;
	}
};

interface LoadedRegistries {
	registries: RegistryDetails[];
	// The ids of those whose saved copy can't be read, nor fetched again so far
	unreadable: string[];
	// When each was last read from its source, by id, where known
	refreshed: Record<string, Refreshed>;
}

const loadRegistries = async (): Promise<LoadedRegistries> => {
	const loaded: LoadedRegistries = {
		registries: [],
		unreadable: [],
		refreshed: {},
	};
	if (!(await exists(REGISTRY_DIR))) return loaded;
	try {
		const folders = (await readDir(REGISTRY_DIR)).filter((e) => e.isDirectory);
		const results = await Promise.all(
			folders.map(
				async ({ name }) =>
					(await loadRegistry(name)) ?? (await recoverRegistry(name)),
			),
		);
		for (const [index, registry] of results.entries()) {
			const { name } = folders[index];
			if (registry) {
				loaded.registries.push(registry);
				const read = await loadRefreshed(registry.id);
				if (read) loaded.refreshed[registry.id] = read;
			}
			// A folder without one, like images left behind, was never a registry
			else if (await exists(await registryFile(name)))
				loaded.unreadable.push(name);
		}
	} catch (error) {
		console.error("The saved registries could not be listed:", error);
	}
	return loaded;
};

/**
 * Fetches the built-in registry and keeps it. Null when it can't be read,
 * like a hosted one while offline.
 */
const syncBuiltinRegistry = async (): Promise<RegistryDetails | null> => {
	let registry: RegistryDetails;
	try {
		registry = await fetchRegistry(BUILTIN_REGISTRY_URL);
	} catch (error) {
		console.error(
			`Built-in registry ${publicRegistryUrl(BUILTIN_REGISTRY_URL) ?? ""} could not be fetched or is not a valid registry:`,
			error,
		);
		return null;
	}
	return addRegistry(registry);
};

const initRegistries = async (): Promise<LoadedRegistries> => {
	if (!(await exists(REGISTRY_DIR)))
		await mkdir(REGISTRY_DIR, { recursive: true });

	// A brand without custom registries (BRAND_CUSTOM_REGISTRIES) shows only
	// the built-in one. Others added before stay on disk, unused.
	const loaded = await loadRegistries();
	const registries = loaded.registries.filter(
		(registry) => BRAND.customRegistries || isBuiltinRegistry(registry),
	);
	const unreadable = BRAND.customRegistries ? loaded.unreadable : [];
	const { refreshed } = loaded;
	const kept = registries.find(isBuiltinRegistry);
	// One the app ships is read on every start, so a new build's registry shows
	// at once. A hosted one starts from the kept copy, so starting never waits
	// on the network; the refresh that follows fetches it. Without a copy it is
	// waited for only when there is no other registry to show.
	const builtin =
		isRemoteUrl(BUILTIN_REGISTRY_URL) && registries.length
			? kept
			: ((await syncBuiltinRegistry()) ?? kept);
	if (!builtin) return { registries, unreadable, refreshed };

	return {
		registries: [builtin, ...registries.filter((r) => r.id !== builtin.id)],
		unreadable: unreadable.filter((id) => id !== builtin.id),
		refreshed,
	};
};

const removeRegistry = async (registryId: string): Promise<void> => {
	const registry = await loadRegistry(registryId);
	if (registry && isBuiltinRegistry(registry)) return;
	const registryFolder = await join(REGISTRY_DIR, registryId);
	if (await exists(registryFolder))
		await remove(registryFolder, { recursive: true });
};

export {
	addRegistry,
	fetchRegistry,
	initRegistries,
	isBuiltinRegistry,
	isInsecureRegistryUrl,
	isRefreshed,
	isUnreachable,
	keepInstalledAssets,
	lookUpRegistry,
	readRegistryFile,
	readTypedRegistry,
	recoverRegistry,
	removeRegistry,
	rereadRegistry,
	saveRefreshed,
	syncBuiltinRegistry,
};
