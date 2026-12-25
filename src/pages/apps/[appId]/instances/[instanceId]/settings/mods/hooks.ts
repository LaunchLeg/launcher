import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { useEffect, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { openDialog } from "#components/ui/dialog.js";
import { type EditableFile, editableFiles } from "#lib/instance/keep.js";
import { sharedModFiles } from "#lib/mods/files.js";
import type { SharedFile } from "#lib/mods/order.js";
import { settingsFor } from "#lib/mods/parts.js";
import { readConfig } from "#lib/patches/run.js";
import {
	type DetailsTab,
	MOD_DIALOG,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/details.js";
import { isKnownTarget, type ModDetails, type Os } from "#schema/registry.js";

/* What the mods screen reads from the game's folder, and its open mod. */

const TABS: DetailsTab[] = ["overview", "settings", "versions", "files"];

// A config file's value as the settings show it
const shownJson = (value: unknown) =>
	typeof value === "string" ? value : JSON.stringify(value);

/**
 * Whether the instance is on disk. Mods that install along with it are only
 * downloaded right away then; otherwise they follow its install.
 */
const useOnDisk = (
	installPath: string | undefined,
	executable: string | undefined,
) => {
	const [installed, setInstalled] = useState(false);
	useEffect(() => {
		if (!installPath || !executable) {
			setInstalled(false);
			return;
		}
		let stale = false;
		join(installPath, executable)
			.then(exists)
			.then((found) => !stale && setInstalled(found))
			.catch(() => !stale && setInstalled(false));
		return () => {
			stale = true;
		};
	}, [installPath, executable]);
	return installed;
};

/** The files several mods have, read again whenever `modsOnDisk` changes. */
const useSharedFiles = (
	appId: string,
	instanceId: string,
	installPath: string | undefined,
	modsOnDisk: string,
) => {
	const [sharedFiles, setSharedFiles] = useState<SharedFile[]>([]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: modsOnDisk says when mods came or went
	useEffect(() => {
		if (!installPath) return;
		let stale = false;
		sharedModFiles({ appId, instanceId, dir: installPath })
			.then((files) => !stale && setSharedFiles(files))
			.catch((err) => console.warn("Reading the mods' files failed:", err));
		return () => {
			stale = true;
		};
	}, [appId, instanceId, installPath, modsOnDisk]);
	return sharedFiles;
};

/** The mod shown in the details dialog, and its tab. */
const useSelectedMod = (mods: ModDetails[]) => {
	const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
	const [tab, setTab] = useState<DetailsTab>("overview");

	// A link to one mod (settings/mods?mod=<id>&tab=settings) opens its
	// details once; the id then leaves the address, so switching sections does
	// not open it again
	const search = useSearch();
	const [, setLocation] = useLocation();
	const params = new URLSearchParams(search);
	const linkedMod = params.get("mod");
	const linkedTab = params.get("tab");
	const linkedAvailable =
		!!linkedMod && mods.some((mod) => mod.id === linkedMod);
	useEffect(() => {
		if (!linkedMod || !linkedAvailable) return;
		setSelectedId(linkedMod);
		setTab(
			TABS.includes(linkedTab as DetailsTab)
				? (linkedTab as DetailsTab)
				: "overview",
		);
		openDialog(MOD_DIALOG);
		setLocation("/settings/mods", { replace: true });
	}, [linkedMod, linkedTab, linkedAvailable, setLocation]);

	return {
		selected: mods.find((mod) => mod.id === selectedId),
		tab,
		setTab,
		openDetails: (mod: ModDetails, open: DetailsTab = "overview") => {
			setSelectedId(mod.id);
			setTab(open);
			openDialog(MOD_DIALOG);
		},
	};
};

/**
 * What the selected mod's config files hold, by setting id: read when its
 * dialog opens and after its settings were applied. The queue writes those to
 * the files, so they are read again once it is done (`writing`).
 */
const useConfigValues = (
	selected: ModDetails | undefined,
	{
		installPath,
		installed,
		variant,
		settingsKey,
		writing,
	}: {
		installPath: string | undefined;
		installed: boolean;
		variant: Os | undefined;
		// The mod's stored settings, as text
		settingsKey: string | undefined;
		writing: boolean;
	},
) => {
	const [current, setCurrent] = useState<Record<string, string>>({});
	// biome-ignore lint/correctness/useExhaustiveDependencies: the mod's id says enough, a refreshed registry brings it as a new object; the settings and the queue's end change what the files hold
	useEffect(() => {
		setCurrent({});
		if (!selected || !installed || !installPath || !variant) return;
		// Each setting's first file target
		const reads = settingsFor(selected, variant).flatMap((setting) => {
			const target = setting.targets
				.filter(isKnownTarget)
				.find((x) => x.type === "config");
			return target?.type === "config" ? [{ setting, target }] : [];
		});
		if (!reads.length) return;
		let stale = false;
		const files = new Map<string, typeof reads>();
		for (const read of reads) {
			const key = `${read.target.format}|${read.target.file}`;
			files.set(key, [...(files.get(key) ?? []), read]);
		}
		for (const list of files.values()) {
			const { file, format } = list[0].target;
			readConfig(
				installPath,
				file,
				format,
				list.map((read) => read.target.path),
			)
				.then((values) => {
					if (stale) return;
					setCurrent((prev) => ({
						...prev,
						...Object.fromEntries(
							list.flatMap((read, index) =>
								values[index] === null || values[index] === undefined
									? []
									: [[read.setting.id, shownJson(values[index])]],
							),
						),
					}));
				})
				// A file that can't be read shows nothing
				.catch(() => {});
		}
		return () => {
			stale = true;
		};
	}, [selected?.id, installed, installPath, variant, settingsKey, writing]);
	return current;
};

/**
 * The selected mod's files the player may edit, read when its Files tab
 * opens: finding them goes through the whole game folder.
 */
const useEditableFiles = (
	selected: ModDetails | undefined,
	{
		tab,
		installPath,
		variant,
	}: {
		tab: DetailsTab;
		installPath: string | undefined;
		variant: Os | undefined;
	},
) => {
	const [editable, setEditable] = useState<EditableFile[]>([]);
	// Whether any of its kept files is there, text or not
	const [anyKept, setAnyKept] = useState(false);
	// Counts what reads them again
	const [filesRead, setFilesRead] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the mod's id says enough, a refreshed registry brings it as a new object; filesRead asks for another read
	useEffect(() => {
		setEditable([]);
		setAnyKept(false);
		if (!selected || tab !== "files" || !installPath || !variant) return;
		const configFiles = settingsFor(selected, variant).flatMap((setting) =>
			setting.targets
				.filter(isKnownTarget)
				.flatMap((target) => (target.type === "config" ? [target.file] : [])),
		);
		let stale = false;
		editableFiles(installPath, selected.keep ?? [], configFiles)
			.then((files) => {
				if (stale) return;
				setEditable(files.editable);
				setAnyKept(files.anyKept);
			})
			.catch((err) => console.warn("Listing the mod's files failed:", err));
		return () => {
			stale = true;
		};
	}, [selected?.id, tab, installPath, variant, filesRead]);
	return {
		editable,
		anyKept,
		readAgain: () => setFilesRead((count) => count + 1),
	};
};

export {
	useConfigValues,
	useEditableFiles,
	useOnDisk,
	useSelectedMod,
	useSharedFiles,
};
