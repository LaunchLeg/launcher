import { appConfigDir, join } from "@tauri-apps/api/path";
import { exists, remove } from "@tauri-apps/plugin-fs";
import { readLibraryFile, writeLibraryFile } from "#lib/data/library.js";
import { type SavedJob, savedQueueSchema } from "#schema/queue.js";

/* The download queue between runs of the launcher: downloads.json */

const queuePath = async () => join(await appConfigDir(), "downloads.json");

/** The jobs of the last run; none when the file is damaged, which is set aside. */
const loadQueue = async (): Promise<SavedJob[]> =>
	(await readLibraryFile(await queuePath(), savedQueueSchema))?.jobs ?? [];

const saveQueue = async (jobs: SavedJob[]): Promise<void> => {
	const path = await queuePath();
	if (jobs.length) await writeLibraryFile(path, { version: 1, jobs });
	else if (await exists(path)) await remove(path);
};

export { loadQueue, saveQueue };
