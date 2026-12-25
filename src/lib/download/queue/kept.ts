import { downloadId, whenStopped } from "#lib/download/index.js";
import type { Target } from "#lib/download/queue/types.js";
import { type KeepRunner, keptPath, withoutCame } from "#lib/instance/keep.js";
import type { DownloadOptions } from "#schema/download.js";
import type { ChecksumValue } from "#schema/registry.js";

/** Puts the files the player keeps aside around the queue's downloads. */
class KeptFiles {
	// By folder, the end of the last download that puts kept files aside:
	// the next one waits for it, see `run`
	private readonly keeping = new Map<string, Promise<void>>();
	/**
	 * By download, the player's files its first run put aside: what a later
	 * run finds besides them came with the download, see `run`
	 */
	readonly first = new Map<string, string[]>();

	/** `updatePatched` changes the kept files listed as patched already. */
	constructor(
		private readonly runner: KeepRunner,
		private readonly updatePatched: (
			target: Target,
			change: (patched: string[]) => string[],
		) => Promise<void>,
	) {}

	// Runs a download with the files the player keeps put aside, and brings
	// them back after it however it ended, once nothing writes into the
	// folder any more. One such download at a time in a folder: another
	// would bring them back under it. A kept file that came with it is new,
	// so its patch tasks run again (see keptPatch).
	// What one that goes on after a pause finds besides the files of its first
	// run came with it. A torrent writes in place, so such a file may not be
	// all there: it stays for the torrent to finish.
	async run(
		options: DownloadOptions,
		download: (options: DownloadOptions) => Promise<ChecksumValue | undefined>,
	): Promise<ChecksumValue | undefined> {
		const keep = options.keep;
		if (!keep?.length) return download(options);
		const dir = options.installDir;
		const id = downloadId(options);
		return this.alone(dir, async () => {
			const theirs = this.first.get(id);
			const aside = await this.runner.stash(
				dir,
				theirs && options.download.source === "torrent"
					? // As paths, never patterns
						theirs.map((path) => `./${path}`)
					: keep,
			);
			if (!theirs) this.first.set(id, aside);
			const had = new Set((theirs ?? aside).map(keptPath));
			// A kept file its checksum leaves out is missing: the download
			// checks it as well, so the files on disk can't skip it
			const dl = options.download;
			const kept = dl.keptChecksum ?? {};
			const missing = Object.keys(kept).some(
				(path) => !had.has(keptPath(path)),
			);
			const full =
				missing && typeof dl.resolvedChecksum !== "string"
					? {
							...options,
							download: {
								...dl,
								resolvedChecksum: { ...dl.resolvedChecksum, ...kept },
							} as DownloadOptions["download"],
						}
					: options;
			let result: ChecksumValue | undefined;
			try {
				result = await download(full);
			} catch (err) {
				// A cancelled download may still be writing
				await whenStopped(dir);
				await this.runner
					.restore(dir)
					.catch((restoreErr) =>
						console.error("Bringing back kept files failed:", restoreErr),
					);
				throw err;
			}
			await this.runner.restore(dir);
			const came = (await this.runner.find(dir, keep).catch(() => []))
				.map(keptPath)
				.filter((file) => !had.has(file));
			if (came.length)
				await this.updatePatched(options, (patched) =>
					withoutCame(patched, came),
				);
			// Recorded as the registry's checksum, which leaves them out
			if (full !== options && result && typeof result !== "string") {
				const kept = new Set(Object.keys(dl.keptChecksum ?? {}));
				const left = Object.entries(result).filter(([path]) => !kept.has(path));
				result = left.length ? Object.fromEntries(left) : undefined;
			}
			return result;
		});
	}

	// Runs `task` once no other holds a folder's kept files
	private async alone<T>(dir: string, task: () => Promise<T>): Promise<T> {
		const before = this.keeping.get(dir) ?? Promise.resolve();
		let release = () => {};
		const done = new Promise<void>((resolve) => {
			release = resolve;
		});
		const mine = before.then(() => done);
		this.keeping.set(dir, mine);
		await before;
		try {
			return await task();
		} finally {
			release();
			if (this.keeping.get(dir) === mine) this.keeping.delete(dir);
		}
	}

	/** Whether a download has a folder's kept files aside now. */
	isAside(installDir: string) {
		return this.keeping.has(installDir);
	}

	/** Brings back what is still aside in a folder no download goes into. */
	restore(installDir: string): Promise<number> {
		return this.alone(installDir, () => this.runner.restore(installDir));
	}
}

export { KeptFiles };
