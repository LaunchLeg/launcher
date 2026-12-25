import { invokeCommand } from "#lib/core/errors.js";
import { whenStopped } from "#lib/download/cancel.js";
import type { SharedFile } from "#lib/mods/order.js";
import type { DownloadConfig, PatchDetails } from "#schema/registry.js";

/*
 * Which files each mod put in the game folder. The backend records them
 * (mods::files) while a download or a patch runs; here is what tells it when
 * one does, and what asks it to take a mod's files out again.
 */

/** The instance whose folder it is. */
interface ModFolder {
	appId: string;
	instanceId: string;
	dir: string;
}

type Work =
	| { type: "download"; modId?: string; key: string }
	// `files`: the only ones it can change, when they are known
	| { type: "patch"; files?: string[] };

type RecordChange =
	// These come in now: what they find in the folder is not theirs
	| { type: "start"; mods: string[] }
	// These came again whole, see settleModOrder
	| { type: "settled"; mods: string[] }
	| { type: "moved" }
	| { type: "forget" };

/** The backend's side of it, replaceable in tests. */
interface ModFilesRunner {
	begin: (folder: ModFolder, work: Work) => Promise<number | null>;
	finish: (session: number, complete: boolean, keep: string[]) => Promise<void>;
	update: (folder: ModFolder, change: RecordChange) => Promise<void>;
}

const modFilesRunner: ModFilesRunner = {
	begin: (folder, work) =>
		invokeCommand<number | null>("begin_mod_files", { ...folder, work }),
	finish: (session, complete, keep) =>
		invokeCommand<void>("finish_mod_files", { session, complete, keep }),
	update: (folder, change) =>
		invokeCommand<void>("update_mod_files", { ...folder, change }),
};

/** What a patch can change: its tasks' files, or any with a script or program in it. */
const patchWork = (patch: PatchDetails): Work => {
	const files = (patch.tasks ?? []).map((task) =>
		"file" in task &&
		typeof task.file === "string" &&
		!("kind" in task && (task.kind === "script" || task.kind === "program"))
			? task.file
			: undefined,
	);
	return files.every((file) => file !== undefined)
		? { type: "patch", files }
		: { type: "patch" };
};

/**
 * Has the backend record what the queue's downloads and patches do to the
 * mods' files, one at a time in a folder: two at once could not be told
 * apart. Recording never fails a download; without a record, a mod's files
 * are removed by its registry's list alone.
 */
class ModFilesWatch {
	private readonly runner: ModFilesRunner;
	// By folder, the end of the last one
	private readonly last = new Map<string, Promise<void>>();

	constructor(runner: ModFilesRunner = modFilesRunner) {
		this.runner = runner;
	}

	/** Runs `run`, recorded for `folder`, or as it is without one. */
	watch = async <T>(
		folder: ModFolder | undefined,
		work: Work,
		keep: string[],
		run: () => Promise<T>,
	): Promise<T> => {
		if (!folder) return run();
		const { dir } = folder;
		const before = this.last.get(dir);
		let release = () => {};
		const mine = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.last.set(dir, mine);
		try {
			await before;
			const session = await this.quiet(() => this.runner.begin(folder, work));
			if (typeof session !== "number") return await run();
			let complete = false;
			try {
				const result = await run();
				complete = true;
				return result;
			} finally {
				// A cancelled one may still be writing
				if (!complete) await whenStopped(dir);
				await this.quiet(() => this.runner.finish(session, complete, keep));
			}
		} finally {
			release();
			if (this.last.get(dir) === mine) this.last.delete(dir);
		}
	};

	/** The instance's folder moved: its record goes along. */
	moved = async (folder: ModFolder) => {
		await this.quiet(() => this.runner.update(folder, { type: "moved" }));
	};

	private async quiet<T>(work: () => Promise<T>): Promise<T | undefined> {
		try {
			return await work();
		} catch (err) {
			console.warn("Recording the mods' files failed:", err);
			return undefined;
		}
	}
}

/** What taking a mod's files out left in the folder, by path. */
interface Removal {
	removed: number;
	// The mod's version of the game's files: verifying restores them
	replaced: string[];
	// Changed since the launcher wrote them
	changed: string[];
}

interface RemovalOptions {
	// The mods that are on: what they have too stays
	enabled: string[];
	// Only the files of other downloads than these go (their downloadKey)
	still?: string[];
	// The registry's list of files to remove
	patterns?: string[];
	// What the player keeps in the folder (folderKeep)
	keep?: string[];
	// The files the game's own downloads bring, as far as they are known
	gameFiles?: string[];
}

/**
 * Takes the files a mod put in the folder out again, and what its registry
 * lists. Never a file that was there before it or that the game brings, one
 * another mod that is on has, one the player keeps, or one that changed since.
 */
const takeOutMod = (
	folder: ModFolder,
	modId: string,
	options: RemovalOptions,
): Promise<Removal> =>
	invokeCommand<Removal>("remove_mod_files", { ...folder, modId, options });

/** The files several of the instance's mods have. */
const sharedModFiles = (folder: ModFolder): Promise<SharedFile[]> =>
	invokeCommand<SharedFile[]>("shared_mod_files", { ...folder });

/** The files downloads are known to bring, by their checksums. */
const checksumFiles = (downloads: readonly DownloadConfig[]): string[] =>
	downloads.flatMap((dl) =>
		[dl.resolvedChecksum, dl.keptChecksum].flatMap((checksum) =>
			checksum && typeof checksum !== "string" ? Object.keys(checksum) : [],
		),
	);

export type {
	ModFilesRunner,
	ModFolder,
	RecordChange,
	Removal,
	RemovalOptions,
	Work,
};
export {
	checksumFiles,
	ModFilesWatch,
	modFilesRunner,
	patchWork,
	sharedModFiles,
	takeOutMod,
};
