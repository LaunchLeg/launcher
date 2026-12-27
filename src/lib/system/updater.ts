import { confirm } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { Update } from "@tauri-apps/plugin-updater";
import { useSyncExternalStore } from "react";

import BRAND from "#lib/core/brand.js";
import {
	invokeCommand,
	LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { translate } from "#lib/core/i18n.js";
import {
	getCheckUpdates,
	getUpdateChannel,
} from "#lib/settings/preferences.js";

/** How a check ended, when it did not restart the launcher. */
type UpdateResult =
	// This is the latest version
	| { status: "latest" }
	// A newer version is out, and the user chose not to install it
	| { status: "declined"; version: string }
	// It is installed, and waits for the launcher to restart
	| { status: "installed"; version: string };

// The check under way, so the one at startup and one from the settings never
// bring up their prompts twice
let pending: Promise<UpdateResult> | undefined;

/** What becomes of an update that is out. */
type UpdateProgress =
	// Waits for the user, who turned it down or wasn't asked yet
	| { status: "available"; version: string }
	// `percent` once its size is known
	| { status: "downloading"; percent?: number }
	| { status: "installed"; version: string };

let progress: UpdateProgress | undefined;
const listeners = new Set<() => void>();

const setProgress = (next: UpdateProgress | undefined) => {
	progress = next;
	for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** The update that is out, being downloaded or waiting for a restart. */
const useUpdateProgress = (): UpdateProgress | undefined =>
	useSyncExternalStore(subscribe, () => progress);

/** Restarts the launcher into the update it installed. */
const restartToUpdate = () => relaunch();

/** Whether a version is a nightly build's (scripts/nightly.mjs). */
const isNightly = (version: string) => version.includes("-nightly.");

/** The plugin's own check knows one address only, so the backend looks. */
const check = async (): Promise<Update | undefined> => {
	const nightly = BRAND.nightly && (await getUpdateChannel()) === "nightly";
	const found = await invokeCommand<
		ConstructorParameters<typeof Update>[0] | null
	>("check_launcher_update", { nightly });
	return found ? new Update(found) : undefined;
};

const run = async (ask: boolean): Promise<UpdateResult> => {
	// One already waits for the restart: nothing to download again
	if (progress?.status === "installed") return progress;
	const update = await check();
	if (!update) {
		setProgress(undefined);
		return { status: "latest" };
	}
	const { version } = update;
	setProgress({ status: "available", version });
	const proceed =
		ask &&
		(await confirm(translate("updater.available", { version }), {
			title: translate("updater.title"),
		}));
	if (!proceed) return { status: "declined", version };
	// Nobody tried a nightly build before, and it opens the same library
	if (isNightly(version)) await invokeCommand("backup_launcher_data");
	let downloaded = 0;
	let contentLength = 0;
	setProgress({ status: "downloading" });
	try {
		await update.downloadAndInstall((event) => {
			if (event.event === "Started")
				contentLength = event.data.contentLength ?? 0;
			if (event.event !== "Progress") return;
			downloaded += event.data.chunkLength;
			if (!contentLength) return;
			const percent = Math.min(
				100,
				Math.floor((downloaded / contentLength) * 100),
			);
			if (progress?.status === "downloading" && progress.percent !== percent)
				setProgress({ status: "downloading", percent });
		});
	} catch (err) {
		setProgress({ status: "available", version });
		// The check worked; getting or installing the update did not
		throw new LauncherError("errors.updater.install_failed", String(err));
	}
	const installed = { status: "installed", version } as const;
	setProgress(installed);
	return installed;
};

/**
 * Checks for a launcher update and offers to install it, or with `ask` off
 * only shows that it is out (see useUpdateProgress). Throws a
 * LauncherError when the check fails. Only for builds with an update server
 * (BRAND_UPDATER_ENDPOINT, see BRAND.updater).
 */
const checkForUpdate = (ask = true): Promise<UpdateResult> => {
	pending ??= run(ask)
		.catch((err) => {
			throw toLauncherError(err, "errors.updater.check_failed");
		})
		.finally(() => {
			pending = undefined;
		});
	return pending;
};

/** How often a launcher left open looks again. */
const CHECK_EVERY = 6 * 60 * 60 * 1000;

/**
 * The check at startup, and with `ask` off the later ones, which bring up no
 * prompt over a game: skipped by builds without an update server and when
 * the user turned it off, and quiet when it fails. Throws only when an update
 * the user agreed to could not be installed, or its backup made.
 */
const update = async (ask = true) => {
	if (!BRAND.updater) return;
	try {
		if (!(await getCheckUpdates())) return;
		await checkForUpdate(ask);
	} catch (err) {
		console.error("Update check failed:", err);
		if (toLauncherError(err).key !== "errors.updater.check_failed") throw err;
	}
};

export {
	CHECK_EVERY,
	checkForUpdate,
	restartToUpdate,
	type UpdateResult,
	useUpdateProgress,
};
export default update;
