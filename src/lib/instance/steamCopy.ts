import { useEffect, useState } from "react";
import { invokeCommand, toLauncherError } from "#lib/core/errors.js";
import { needsAccount, type WithAccount } from "#lib/download/auth.js";
import { cancelledError, stopCommand } from "#lib/download/cancel.js";
import type { PatchItem } from "#lib/download/items.js";
import { instanceChoices, instanceFiles } from "#lib/instance/choices.js";
import { folderKeep } from "#lib/instance/keep.js";
import { showProgress } from "#lib/instance/move.js";
import { candidateExecutables } from "#lib/mods/core.js";
import type { CopyJob } from "#schema/download.js";
import type {
	AppDetails,
	DownloadConfig,
	InstanceDetails,
	Os,
	SteamDownloadConfig,
} from "#schema/registry.js";

/*
 * A game Steam has installed already, copied into the launcher's folder in
 * place of downloading it (src-tauri/src/providers/steam/library.rs). Steam's
 * own copy is never used where it is: the launcher updates, patches and
 * deletes the files it installs, which would break Steam's.
 */

interface SteamGame {
	appId: number;
	name: string;
	dir: string;
	size: number;
	// Of the files asked about, those the game has
	present: string[];
	// The manifest each depot it has is at, by depot id
	manifests: Record<string, string>;
}

type SteamVersion = "same" | "other";

/** The Steam apps an instance is: where it downloads from, and runs as. */
const steamAppIds = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): { downloads: number[]; all: number[] } => {
	// Whichever source is picked: Steam may not be the first
	const picks = instanceChoices(instance, os).flatMap((choice) =>
		choice.options.map((option) => ({ [choice.id]: option.id })),
	);
	const downloads = [
		...new Set(
			[undefined, ...picks]
				.flatMap((pick) => instanceFiles(instance, os, pick))
				.flatMap((download) =>
					download.source === "steam" ? [Number(download.appId)] : [],
				),
		),
	];
	const runsAs = instance.launch?.steam?.appId ?? app.launch?.steam?.appId;
	return {
		downloads,
		all: [...new Set([...downloads, ...(runsAs ? [runsAs] : [])])],
	};
};

/**
 * The game in Steam's library that is this instance for a variant. It needs
 * the file the game starts, which also tells the systems' files apart. When
 * the registry names none, only an app its files download from counts: the
 * one a game runs as can be another (Spacewar).
 */
const steamGameFor = async (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): Promise<SteamGame | undefined> => {
	const { downloads, all } = steamAppIds(app, instance, os);
	if (!all.length) return undefined;
	const files = candidateExecutables(app, instance, os);
	const found = await invokeCommand<SteamGame[]>("find_steam_games", {
		appIds: all,
		files,
	});
	return found.find((game) =>
		files.length ? game.present.length > 0 : downloads.includes(game.appId),
	);
};

const isSteam = (download: DownloadConfig): download is SteamDownloadConfig =>
	download.source === "steam";

/**
 * Whether Steam has the version these downloads bring, told by the depots'
 * manifests: a branch is only a name for some of them. Undefined when no
 * download is from Steam, so there is nothing to compare.
 */
const steamVersion = (
	game: Pick<SteamGame, "manifests">,
	downloads: DownloadConfig[],
): SteamVersion | undefined => {
	const depots = downloads.filter(isSteam);
	if (!depots.length) return undefined;
	return depots.every(
		(depot) => game.manifests[String(depot.depotId)] === depot.manifestId,
	)
		? "same"
		: "other";
};

/**
 * What limits the copy of another version: only the files the wanted one has
 * (`all`: those of its mods too), and the ones the player keeps. The rest
 * would stay behind, as a download removes nothing. No limit for the same
 * version, or when some files come from elsewhere: which ones isn't known.
 */
const copyLimits = (
	game: Pick<SteamGame, "manifests">,
	app: AppDetails,
	downloads: DownloadConfig[],
	all: DownloadConfig[],
): Pick<CopyJob, "only" | "keep"> =>
	steamVersion(game, downloads) === "other" && downloads.every(isSteam)
		? { only: all.filter(isSteam), keep: folderKeep(app) }
		: {};

/** The same, looked for while `wanted`; undefined until found. */
const useSteamGame = (
	app: AppDetails | undefined,
	instance: InstanceDetails | undefined,
	os: Os | undefined,
	wanted: boolean,
): SteamGame | undefined => {
	const [game, setGame] = useState<SteamGame>();
	useEffect(() => {
		setGame(undefined);
		if (!wanted || !app || !instance || !os) return;
		let live = true;
		steamGameFor(app, instance, os)
			.then((found) => {
				if (live) setGame(found);
			})
			.catch((err) => console.warn("Looking in Steam failed:", err));
		return () => {
			live = false;
		};
	}, [app, instance, os, wanted]);
	return game;
};

/**
 * Copies the files, for the queue; the backend deletes a stopped copy.
 * Reading what the wanted version has may need a Steam account.
 */
const runCopy = async (
	{ steamAppId, to, only, keep = [] }: CopyJob,
	{
		id,
		signal,
		patchItem,
		withAccount,
	}: {
		id: string;
		signal: AbortSignal;
		patchItem: PatchItem;
		withAccount: WithAccount;
	},
): Promise<void> => {
	if (signal.aborted) throw cancelledError();
	let settled = false;
	const stop = () => stopCommand(id, () => settled);
	signal.addEventListener("abort", stop, { once: true });
	try {
		await withAccount(!!only?.some(needsAccount), async (account) => {
			// The user may have cancelled while signing in
			if (signal.aborted) throw cancelledError();
			await invokeCommand<void>("copy_steam_game", {
				appId: steamAppId,
				target: to,
				accountName: account ?? null,
				only: only ?? null,
				keep,
				downloadId: id,
				channel: showProgress(patchItem),
			});
		});
	} catch (err) {
		throw toLauncherError(err, "errors.copy_steam_game.failed");
	} finally {
		settled = true;
		signal.removeEventListener("abort", stop);
	}
};

export type { SteamGame, SteamVersion };
export {
	copyLimits,
	runCopy,
	steamAppIds,
	steamGameFor,
	steamVersion,
	useSteamGame,
};
