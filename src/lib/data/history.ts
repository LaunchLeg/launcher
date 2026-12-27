import { appConfigDir, join } from "@tauri-apps/api/path";
import { exists, remove } from "@tauri-apps/plugin-fs";
import { readLibraryFile, writeLibraryFile } from "#lib/data/library.js";
import { type HistoryEntry, savedHistorySchema } from "#schema/queue.js";

/* What the download queue did lately: download-history.json */

const historyPath = async () =>
	join(await appConfigDir(), "download-history.json");

const loadHistory = async (): Promise<HistoryEntry[]> =>
	(await readLibraryFile(await historyPath(), savedHistorySchema))?.entries ??
	[];

const saveHistory = async (entries: HistoryEntry[]): Promise<void> => {
	const path = await historyPath();
	if (entries.length) await writeLibraryFile(path, { version: 1, entries });
	else if (await exists(path)) await remove(path);
};

export { loadHistory, saveHistory };
