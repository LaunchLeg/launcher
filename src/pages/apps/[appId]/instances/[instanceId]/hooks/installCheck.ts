import { path } from "@tauri-apps/api";
import { exists, readDir } from "@tauri-apps/plugin-fs";
import { useEffect, useRef, useState } from "react";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import {
	diskLookup,
	type ExecutableLookup,
	resolveExecutable,
} from "#lib/instance/executable.js";
import {
	detectVariant,
	entryVariant,
	searchesExecutable,
} from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	candidateExecutables,
	foundGroupPicks,
	instanceExecutable,
	requiredGroups,
	unmetGroups,
} from "#lib/mods/core.js";
import type { InstallFolder } from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface InstallCheckOptions extends LaunchTarget {
	folder: InstallFolder;
	downloadsIdle: boolean;
	// Called before the page's own checks, not before those of a launch
	onCheck: () => void;
}

/** Whether an instance is installed, by what is in its folder. */
const useInstallCheck = ({
	appId,
	instanceId,
	appData,
	instanceData,
	folder: { savedEntry, setInstanceDir, resolveInstallDir },
	downloadsIdle,
	onCheck,
}: InstallCheckOptions) => {
	const library = useLibrary();
	const { downloadState, isHeld } = useDownload();

	// What the last look at its files found. Until there is one for the
	// instance as it is now, the library's record of it stands.
	const checkKey = `${appId}/${instanceId}/${savedEntry?.status}`;
	const [check, setCheck] = useState<{
		key: string;
		installed: boolean;
		needsMod: boolean;
	}>();
	const checked = check?.key === checkKey ? check : undefined;
	const installed = checked?.installed ?? savedEntry?.status === "installed";
	// The instance's files are there, but not a mod the game needs (one of
	// a required group): its executable may come with it
	const needsMod = checked?.needsMod ?? false;
	// Neither looked at nor recorded: an entry of an older release
	const installUnknown =
		library.loading || (!checked && !!savedEntry && !savedEntry.status);
	// What the last install check found; see hooks/play
	const detectedVariant = useRef<Os | undefined>(undefined);

	// Register the instance in the library as soon as it is found on disk, so the
	// settings screen (which reads the library) reflects the install. No-ops when
	// the library is still loading or an entry already exists, so a re-download
	// never clobbers the user's per-instance settings.
	const ensureLibraryEntry = async (
		installPath: string,
		os: Os,
		mods?: Record<string, boolean>,
		executable?: string,
	) => {
		if (!appId || !instanceId || !appData || !instanceData) return;
		if (library.loading || library.getEntry(appId, instanceId)) return;
		// Found just before its files are deleted
		if (isHeld(installPath)) return;
		await library
			.addEntry({
				appId,
				instanceId,
				appName: appData.name,
				instanceName: instanceData.name,
				os,
				installPath,
				// The required mods found in the folder
				...(mods && Object.keys(mods).length ? { mods } : {}),
				// The game's executable found there
				...(executable ? { executable } : {}),
				// Found with its files in place
				status: "installed",
				addedAt: new Date().toISOString(),
			})
			// An entry file the library could not read stays as it is
			.catch((err) => console.warn("Adding the library entry failed:", err));
	};

	// Whether something is being written into the folder: a file found in it
	// now may not be the game, and would be kept as if it were
	const filesArriving = (dir: string) =>
		downloadState.some(
			(item) =>
				item.instanceId === instanceId &&
				item.installDir === dir &&
				isPending(item),
		);

	// The file the instance starts for a variant, found in `dir` when the
	// registry names none (see lib/instance/executable). What was looked for
	// is kept in the library entry, or comes back to go in a new one. Not
	// looked for while files arrive, nor in a download that never finished:
	// the remembered one stands meanwhile.
	const findExecutable = async (
		dir: string,
		os: Os,
		entry: LibraryEntry | undefined,
		lookup: ExecutableLookup = diskLookup(appData, instanceData),
	) => {
		const saved = library.getEntry(appId, instanceId);
		if (filesArriving(dir) || (saved && saved.status !== "installed"))
			return {
				file: instanceExecutable(appData, instanceData, entry, os),
				searched: false,
			};
		const resolved = await resolveExecutable(
			dir,
			appData,
			instanceData,
			entry,
			os,
			lookup,
		);
		if (
			resolved.searched &&
			saved &&
			saved.installPath === dir &&
			entryVariant(saved) === os &&
			saved.executable !== resolved.file
		)
			await library
				.updateEntry(appId, instanceId, { executable: resolved.file })
				.catch((err) =>
					console.warn("Keeping the game's executable failed:", err),
				);
		return resolved;
	};

	// Identifies the latest install check: an older one that finishes later
	// (for the instance shown before, say) must not overwrite its result
	const installCheck = useRef(0);
	const validateInstall = async (dirOnly?: boolean) => {
		const run = ++installCheck.current;
		if (!appId || !instanceId || !appData || !instanceData) return false;
		const dir = await resolveInstallDir();
		if (!dir) return false;
		const latest = () => run === installCheck.current;
		if (latest()) setInstanceDir(dir);
		// A library entry pins its variant. A folder without one is checked for
		// every variant this machine can use, for the app's executable and the
		// ones the mods it needs bring, or for a file that may be the game
		// when the registry names none.
		const saved = library.getEntry(appId, instanceId);
		const lookup = diskLookup(appData, instanceData);
		const os =
			entryVariant(saved) ??
			(await detectVariant(
				dir,
				appData,
				instanceData,
				(v) => candidateExecutables(appData, instanceData, v),
				async (v) =>
					searchesExecutable(appData, instanceData) &&
					!filesArriving(dir) &&
					(await lookup.search(dir, v).catch(() => [])).length > 0,
			));
		// A folder without an entry starts the required mods found in it
		const entry =
			saved ??
			(os
				? ({
						mods: await foundGroupPicks(
							appData,
							instanceData,
							os,
							async (file) => exists(await path.join(dir, file)),
						),
					} as LibraryEntry)
				: undefined);
		const resolved = os
			? await findExecutable(dir, os, entry, lookup)
			: { file: undefined, searched: false };
		const executable = resolved.file;
		const found =
			!!executable && (await exists(await path.join(dir, executable)));
		// Files that came, with nothing in them that looks like the game:
		// installed all the same, and launching says to pick the file. An
		// empty folder (another one picked since) is not an install.
		const nothingFound =
			resolved.searched &&
			!executable &&
			saved?.status === "installed" &&
			(await readDir(dir).catch(() => [])).length > 0;
		// The game also needs one mod of each required group, and its files
		// must have all come: a download that stopped may have left the
		// executable half written
		const unmet = os ? unmetGroups(appData, instanceData, entry, os) : [];
		const isInstalled = dirOnly
			? await exists(dir)
			: (found || nothingFound) &&
				unmet.length === 0 &&
				saved?.status !== "incomplete";
		const missingMod =
			!dirOnly &&
			!isInstalled &&
			!!os &&
			!!saved &&
			(saved.status === "installed" || found) &&
			requiredGroups(appData, instanceData, os).length > 0 &&
			(await exists(dir));
		if (latest()) {
			detectedVariant.current = os;
			setCheck({
				key: checkKey,
				installed: isInstalled,
				needsMod: missingMod,
			});
		}
		if (isInstalled && os)
			await ensureLibraryEntry(
				dir,
				os,
				entry?.mods,
				resolved.searched ? executable : undefined,
			);
		// An older release's entry, found installed: kept as such
		if (isInstalled && !dirOnly && saved && !saved.status)
			await library
				.updateEntry(appId, instanceId, { status: "installed" })
				.catch((err) =>
					console.warn("Keeping the install status failed:", err),
				);
		return isInstalled;
	};

	// Checked again once the library is loaded, which the check needs
	// biome-ignore lint/correctness/useExhaustiveDependencies: a look at the disk, with each render's functions: only when what it goes by changed
	useEffect(() => {
		onCheck();
		validateInstall();
	}, [
		instanceId,
		appId,
		installed,
		library.loading,
		downloadsIdle,
		// Its files all came: the game's executable can be looked for
		savedEntry?.status,
		// Deleted along with its files
		!!savedEntry,
	]);

	return {
		installed,
		needsMod,
		installUnknown,
		detectedVariant,
		findExecutable,
		validateInstall,
	};
};

type InstallCheck = ReturnType<typeof useInstallCheck>;

export type { InstallCheck };
export default useInstallCheck;
