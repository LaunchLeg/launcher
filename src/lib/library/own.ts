import BRAND from "#lib/core/brand.js";
import { LauncherError } from "#lib/core/errors.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, Os } from "#schema/registry.js";

/*
 * Games the player adds from this computer. Each is a library entry with
 * `own` set, and an app with one version and nothing to download made from
 * it, which the registry provider lists next to the registries' games: they
 * are launched, timed and sorted as any other. Their files are never
 * downloaded, verified, moved or deleted.
 */

const OWN_PREFIX = "own.";
const OWN_VERSION = "own";

/** A brand with only its own registry has only its games. */
const canAddGames = BRAND.customRegistries && BRAND.layout === "library";

/** For what an app shows; what touches files goes by the entry's `own`. */
const isOwnGame = (appId: string) => appId.startsWith(OWN_PREFIX);

const ownApp = (
	{ appId, instanceId, appName, os, own }: LibraryEntry,
	coverUrl: (appId: string, file: string) => string,
): AppDetails | undefined => {
	if (!own) return undefined;
	const cover = own.cover ? coverUrl(appId, own.cover) : "";
	return {
		id: appId,
		name: appName,
		assets: { logo: cover, background: cover, card: cover },
		launch: { executable: { [os ?? "windows"]: own.file } },
		instances: [{ version: instanceId, tasks: [] }],
	};
};

/** The player's games as apps; `coverUrl` gives a kept picture's address. */
const ownApps = (
	entries: readonly LibraryEntry[],
	coverUrl: (appId: string, file: string) => string,
): AppDetails[] =>
	canAddGames ? entries.flatMap((entry) => ownApp(entry, coverUrl) ?? []) : [];

interface PickedFile {
	installPath: string;
	file: string;
	os: Os;
	// What the game may be called: the file's name
	name: string;
}

/** What a picked file says: its folder, and the system it is for. */
const pickedFile = (path: string, host: Os): PickedFile => {
	const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	const file = path.slice(cut + 1);
	// A drive's or the system's root keeps its slash
	const folder = path.slice(0, cut);
	return {
		installPath:
			!folder || /^[a-z]:$/i.test(folder) ? path.slice(0, cut + 1) : folder,
		file,
		os: /\.(exe|bat|cmd)$/i.test(file) ? "windows" : host,
		name: file
			.replace(/\.[a-z0-9_]{1,8}$/i, "")
			.replace(/[_-]+/g, " ")
			.trim(),
	};
};

interface OwnGame extends Omit<PickedFile, "name"> {
	name: string;
	launchArgs?: string;
}

const sameFile = (a: string, b: string) =>
	a.replaceAll("\\", "/").toLowerCase() ===
	b.replaceAll("\\", "/").toLowerCase();

/** Fails when the library has a game that starts this very file. */
const checkNew = (
	entries: readonly LibraryEntry[],
	{ installPath, file }: Pick<OwnGame, "installPath" | "file">,
	except?: string,
) => {
	const path = `${installPath}/${file}`;
	const known = entries.find((entry) => {
		const starts = entry.own?.file ?? entry.startFile ?? entry.executable;
		return (
			entry.appId !== except &&
			starts &&
			sameFile(`${entry.installPath}/${starts}`, path)
		);
	});
	if (known)
		throw new LauncherError("errors.library.own_exists", undefined, {
			game: known.appName,
		});
};

const newOwnEntry = ({
	name,
	installPath,
	file,
	os,
	launchArgs,
}: OwnGame): LibraryEntry => ({
	appId: `${OWN_PREFIX}${crypto.randomUUID()}`,
	instanceId: OWN_VERSION,
	appName: name,
	own: { file },
	os,
	installPath,
	...(launchArgs?.trim() && {
		launchArgs: launchArgs.trim(),
		argsMode: "append",
	}),
	status: "installed",
	addedAt: new Date().toISOString(),
});

export type { OwnGame, PickedFile };
export { canAddGames, checkNew, isOwnGame, newOwnEntry, ownApps, pickedFile };
