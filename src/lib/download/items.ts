import {
	type CopyJob,
	type DownloadItem,
	type DownloadOptions,
	DownloadStatus,
	type InstanceManifest,
	type MoveJob,
} from "#schema/download.js";
import type {
	DownloadConfig,
	PatchDetails,
	SteamDownloadConfig,
} from "#schema/registry.js";

/*
 * Queue items: what identifies a download, and how downloads and patches
 * are listed. Imports nothing that runs, so checksums.ts can use it too.
 */

// Changes the queue's list; returning the list as it was changes nothing
type SetDownload = (
	change: (current: DownloadItem[]) => DownloadItem[],
) => void;
type PatchItem = (patch: (item: DownloadItem) => Partial<DownloadItem>) => void;

/**
 * A download's identity within an instance: the same files going to the same
 * place. Also the key of its checksum record in the library entry.
 */
const downloadKey = (dl: DownloadConfig): string => {
	switch (dl.source) {
		// Two picks of files from one depot (or torrent) are two downloads
		case "steam":
			return `steam:${dl.appId}:${dl.depotId}:${dl.manifestId}:${JSON.stringify(dl.files ?? [])}:${dl.path ?? ""}`;
		case "https":
			return `https:${dl.url}:${dl.path ?? ""}`;
		case "page":
			return `page:${dl.url}:${dl.path ?? ""}`;
		// The same whichever release "latest" is: a new one is an update of it
		case "release":
			return `release:${dl.provider ?? "github"}:${dl.host ?? ""}:${dl.repo}:${dl.release ?? "latest"}:${dl.prerelease ? "pre" : ""}:${dl.file}:${dl.path ?? ""}`;
		// The same whichever build is the newest: a new one is an update of it
		case "actions":
			return `actions:${dl.repo}:${dl.workflow}:${dl.branch}:${dl.artifact}:${dl.path ?? ""}`;
		// The same whatever address the answer gives: a new one is an update
		case "request":
			// Without a match as before there were any: installs are recorded so
			return `request:${dl.url}:${dl.key}:${dl.match ? `${dl.match.list ?? ""}:${dl.match.field}:${dl.match.value}:` : ""}${dl.path ?? ""}`;
		case "torrent":
			return `torrent:${dl.url}:${JSON.stringify(dl.files ?? [])}:${dl.path ?? ""}`;
	}
};

/** Queue identity of a download: the same files going to the same directory. */
const downloadId = (
	options: Pick<DownloadOptions, "installDir" | "download">,
): string => `${options.installDir}|${downloadKey(options.download)}`;

interface QueueOptions {
	// Steam manifests fetched earlier, used to show sizes while queued
	manifests?: InstanceManifest[];
	// Sizes of other downloads read earlier (see probeSize), by downloadKey,
	// as transferred: what their progress counts
	sizes?: Record<string, number>;
}

/** Queue identity of a patch run for an instance folder. */
const patchItemId = (installDir: string, patch: PatchDetails): string =>
	`${installDir}|patch:${patch.id}`;

/** Queue identity of moving the game in an instance folder. */
const moveItemId = (installDir: string): string => `${installDir}|move`;

/**
 * Lists moving a game, before whatever still waits: a download that takes
 * hours should not hold it up.
 */
const queueMove = (job: MoveJob, setDownload: SetDownload) =>
	setDownload((current) => {
		const firstQueued = current.findIndex(
			(i) => i.status === DownloadStatus.Queued && !i.moveTo,
		);
		const at = firstQueued === -1 ? current.length : firstQueued;
		return [
			...current.slice(0, at),
			{
				id: moveItemId(job.from),
				instanceId: job.instanceId,
				installDir: job.from,
				moveTo: job.to,
				status: DownloadStatus.Queued,
				total: { size: 0, files: 0 },
				progress: { size: 0, files: 0, fetched: 0 },
				workingFile: "",
			},
			...current.slice(at),
		];
	});

/** Queue identity of copying a game into an instance folder. */
const copyItemId = (installDir: string): string => `${installDir}|copy`;

/** Lists copying a game, before whatever still waits, as queueMove does. */
const queueCopy = (job: CopyJob, setDownload: SetDownload) =>
	setDownload((current) => {
		const firstQueued = current.findIndex(
			(i) => i.status === DownloadStatus.Queued && !i.moveTo && !i.copyFrom,
		);
		const at = firstQueued === -1 ? current.length : firstQueued;
		return [
			...current.slice(0, at),
			{
				id: copyItemId(job.to),
				instanceId: job.instanceId,
				installDir: job.to,
				copyFrom: job.from,
				status: DownloadStatus.Queued,
				total: { size: 0, files: 0 },
				progress: { size: 0, files: 0, fetched: 0 },
				workingFile: "",
			},
			...current.slice(at),
		];
	});

/** The manifest fetched for this download: same manifest, same file list. */
const manifestFor = (
	manifests: InstanceManifest[],
	dl: Pick<SteamDownloadConfig, "manifestId" | "files">,
): InstanceManifest | undefined =>
	manifests.find(
		(m) =>
			m.manifestId === dl.manifestId &&
			JSON.stringify(m.files ?? []) === JSON.stringify(dl.files ?? []),
	);

/** One step of a queued job: a download, or a patch run. */
type JobStep =
	| { download: DownloadOptions; patch?: undefined }
	| { patch: PatchDetails; keep?: string[]; download?: undefined };

/** Queue identity of a job's step in an instance folder. */
const stepId = (installDir: string, step: JobStep): string =>
	step.download
		? downloadId(step.download)
		: patchItemId(installDir, step.patch);

/** A step's identity in its folder, the same wherever the folder is. */
const stepKey = (installDir: string, id: string): string =>
	id.slice(installDir.length + 1);

/** A job's step as a queue item, waiting for its turn. */
const stepItem = (
	target: { instanceId: string; installDir: string },
	step: JobStep,
	{ manifests = [], sizes = {} }: QueueOptions = {},
): DownloadItem => {
	const status = DownloadStatus.Queued;
	const progress = { size: 0, files: 0, fetched: 0 };
	if (step.patch)
		return {
			id: patchItemId(target.installDir, step.patch),
			instanceId: target.instanceId,
			installDir: target.installDir,
			patch: step.patch,
			...(step.keep?.length && { keep: step.keep }),
			status,
			total: { size: 0, files: 0 },
			progress,
			workingFile: step.patch.name ?? step.patch.id,
		};
	const options = step.download;
	const dl = options.download;
	const manifest =
		dl.source === "steam" ? manifestFor(manifests, dl) : undefined;
	return {
		id: downloadId(options),
		instanceId: options.instanceId,
		installDir: options.installDir,
		download: dl,
		modId: options.modId,
		...(options.keep?.length && { keep: options.keep }),
		status,
		total: {
			size: manifest?.totalUncompressedSize ?? sizes[downloadKey(dl)] ?? 0,
			files: 0,
		},
		progress,
		workingFile: "",
	};
};

/**
 * Lists a job's items, in its order, at the end of the queue or, with
 * `priority`, before whatever still waits; either way behind what already
 * goes into the job's folder. An item listed already and not finished is
 * the job's too, rather than a second one: a patch still waiting takes the
 * job's body for it and moves behind the job's earlier steps. A finished
 * one is listed anew. Returns `current` when nothing changed.
 */
const listJob = (
	current: DownloadItem[],
	installDir: string,
	items: DownloadItem[],
	priority: boolean,
): DownloadItem[] => {
	const ids = new Set(items.map((item) => item.id));
	const list = current.filter(
		(item) => !(ids.has(item.id) && item.status === DownloadStatus.Done),
	);
	const pending = (item: DownloadItem) => item.status !== DownloadStatus.Done;
	const firstQueued = list.findIndex(
		(item) => item.status === DownloadStatus.Queued,
	);
	let lastHere = -1;
	list.forEach((item, index) => {
		if (item.installDir === installDir && pending(item)) lastHere = index;
	});
	let cursor = !priority
		? list.length
		: Math.max(firstQueued === -1 ? list.length : firstQueued, lastHere + 1);
	// Where the job's last step so far is
	let last = -1;
	const seen = new Set<string>();
	for (const item of items) {
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		const index = list.findIndex((listed) => listed.id === item.id);
		if (index === -1) {
			const at = Math.max(cursor, last + 1);
			list.splice(at, 0, item);
			cursor = at + 1;
			last = at;
			continue;
		}
		const listed = list[index];
		if (!listed.patch || listed.status !== DownloadStatus.Queued) {
			last = Math.max(last, index);
			continue;
		}
		const moved = {
			...listed,
			patch: item.patch,
			workingFile: item.workingFile,
		};
		if (index > last) {
			list[index] = moved;
			last = index;
			continue;
		}
		list.splice(index, 1);
		list.splice(last, 0, moved);
		if (cursor > index && cursor <= last) cursor--;
	}
	const same =
		list.length === current.length &&
		list.every((item, index) => item === current[index]);
	return same ? current : list;
};

export type { JobStep, PatchItem, QueueOptions, SetDownload };
export {
	copyItemId,
	downloadId,
	downloadKey,
	listJob,
	manifestFor,
	moveItemId,
	patchItemId,
	queueCopy,
	queueMove,
	stepId,
	stepItem,
	stepKey,
};
