import {
	RiDownloadLine,
	RiFileCopy2Line,
	RiFolderAddLine,
} from "@remixicon/react";
import { join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { useLibrary } from "#components/providers/library.js";
import { useRunningGuard } from "#components/providers/running.js";
import Button from "#components/ui/button.js";
import { Notice } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import { diskLookup, resolveExecutable } from "#lib/instance/executable.js";
import { isInside } from "#lib/instance/move.js";
import { useSteamGame } from "#lib/instance/steamCopy.js";
import {
	currentVariant,
	detectVariant,
	searchesExecutable,
} from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	candidateExecutables,
	foundGroupPicks,
	instanceExecutable,
} from "#lib/mods/core.js";
import { requestDownload } from "#pages/apps/[appId]/instances/[instanceId]/components/registryPicker.js";
import {
	useDefaultInstallPath,
	useGameFiles,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/files.js";
import type { LibraryEntry } from "#schema/library.js";

/** An instance that isn't in the library: importing it, or copying Steam's. */
const NotInstalled = ({ target }: { target: LaunchTarget }) => {
	const { appId, instanceId, appData, instanceData } = target;
	const t = useTranslations();
	const { showError } = useErrors();
	const { addEntry } = useLibrary();
	const runningGuard = useRunningGuard();
	const { savesKept, validDir, startVerify } = useGameFiles(target);
	const { path: defaultInstallPath, gamesDir } = useDefaultInstallPath(
		appId,
		instanceId,
	);
	// The one this machine would install
	const variant = currentVariant(appData, instanceData, undefined);
	// The game in Steam's library, offered while it isn't in this one
	const steamGame = useSteamGame(appData, instanceData, variant, true);

	const handleImport = async () => {
		const chosen = (await open({
			directory: true,
			recursive: true,
			defaultPath: defaultInstallPath || undefined,
		})) as string | null;
		if (!chosen || !validDir(chosen)) return;
		// The tool that opens it looks for its updates and DLC only there
		if (gamesDir && !isInside(chosen, gamesDir)) {
			await showError("errors.move.outside_games", {
				params: { game: appData.name, path: gamesDir },
			});
			return;
		}
		// The variant found in the folder, else the one this machine prefers.
		// For an app whose registry names no executable, a folder with a file
		// that may be the game has the variant.
		const lookup = diskLookup(appData, instanceData);
		const detected = await detectVariant(
			chosen,
			appData,
			instanceData,
			(v) => candidateExecutables(appData, instanceData, v),
			async (v) =>
				searchesExecutable(appData, instanceData) &&
				(await lookup.search(chosen, v).catch(() => [])).length > 0,
		);
		const os = detected ?? variant;
		// The required mods whose files are in the folder are the ones on
		const found = detected
			? await foundGroupPicks(appData, instanceData, detected, (file) =>
					join(chosen, file).then(exists),
				)
			: {};
		const newEntry: LibraryEntry = {
			appId,
			instanceId,
			appName: appData.name,
			instanceName: instanceData.name,
			os,
			installPath: chosen,
			...(Object.keys(found).length ? { mods: found } : {}),
			addedAt: new Date().toISOString(),
		};
		// The game's executable in the folder, when the registry names none
		if (detected) {
			const resolved = await resolveExecutable(
				chosen,
				appData,
				instanceData,
				newEntry,
				detected,
				lookup,
			);
			if (resolved.searched && resolved.file)
				newEntry.executable = resolved.file;
		}
		// Its files are there when the game's executable is
		newEntry.status =
			detected && instanceExecutable(appData, instanceData, newEntry, detected)
				? "installed"
				: "incomplete";
		try {
			await addEntry(newEntry);
		} catch (err) {
			await showError(err, { defaultKey: "errors.library.save_failed" });
			return;
		}

		// Check what was imported against the registry right away. A folder
		// without the game's executable is not an install, so it is only
		// listed: downloading a whole game into it is the user's call.
		const imported =
			detected && instanceExecutable(appData, instanceData, newEntry, detected);
		if (!detected || !imported) return;
		// Verifying overwrites files a running game has locked
		if (await runningGuard(appId, instanceId, chosen, imported)) return;
		if (!(await savesKept(newEntry, "verify"))) return;
		startVerify(newEntry, detected);
	};

	// Its page has the download dialog, which copies it
	const copyFromSteam = () => {
		requestDownload(appId);
		navigate(`/apps/${appId}/instances/${instanceId}`);
	};

	return (
		<Notice
			icon={<RiDownloadLine />}
			action={
				<div className="flex flex-row flex-wrap gap-1.5">
					<Button variant="secondary" size="sm" onClick={handleImport}>
						<RiFolderAddLine className="size-4" />
						{t("settings.instance.import")}
					</Button>
					{steamGame && (
						<Button
							variant="secondary"
							size="sm"
							title={steamGame.dir}
							onClick={copyFromSteam}
						>
							<RiFileCopy2Line className="size-4" />
							{t("steam_copy.from_settings", {
								size: bytesToSize(steamGame.size),
							})}
						</Button>
					)}
				</div>
			}
		>
			{t("settings.instance.not_in_library")}
		</Notice>
	);
};

export default NotInstalled;
