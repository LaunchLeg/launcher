import { useRef, useState } from "react";
import { useAuth } from "#components/providers/auth.js";
import { closeDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import type { DiskSpace } from "#lib/core/utils.js";
import { isSignInCancelled, needsAccount } from "#lib/download/auth.js";
import {
	downloadKey,
	fetchManifest,
	manifestFor,
	probeSize,
} from "#lib/download/index.js";
import type { DownloadSize, InstanceManifest } from "#schema/download.js";
import type { DownloadConfig, SteamDownloadConfig } from "#schema/registry.js";

/**
 * What a download takes, for the download dialog: Steam downloads have a
 * manifest that gives their size; the others are asked for theirs (see
 * probeSize). `game` names the game in error messages.
 */
const useDownloadEstimate = (game: string) => {
	const auth = useAuth();
	const { showError } = useErrors();
	const [manifestData, setManifestData] = useState<InstanceManifest[]>([]);
	// Sizes of the HTTPS and torrent downloads, by downloadKey, for the
	// download dialog: `null` when one could not be read
	const [probedSizes, setProbedSizes] = useState<
		Record<string, DownloadSize | null>
	>({});
	// The downloads asked for their size since the last reset, by downloadKey
	const probing = useRef(new Set<string>());
	// Identifies the latest manifest fetch, so an older one cannot add to it
	const manifestRun = useRef(0);

	// Drops what was read; a size probe still out is ignored when it answers
	const reset = () => {
		setManifestData([]);
		probing.current = new Set();
		setProbedSizes({});
	};

	// Asks for the sizes of a variant's HTTPS and torrent downloads, all at
	// once, but not again for one asked already: picking another DLC keeps
	// the sizes of the rest. Never holds up the download: one that cannot be
	// read in time counts as unknown, and is asked again the next time.
	const loadSizes = (downloads: DownloadConfig[]) => {
		const asked = probing.current;
		for (const dl of downloads) {
			const key = downloadKey(dl);
			if (asked.has(key)) continue;
			asked.add(key);
			probeSize(dl).then((size) => {
				if (asked !== probing.current) return;
				if (!size) asked.delete(key);
				setProbedSizes((prev) => ({ ...prev, [key]: size }));
			});
		}
	};

	// Fetches the sizes shown in the download dialog for a variant's Steam
	// downloads. One that is not public needs a Steam account, so this is
	// where the sign-in comes up; closing it closes the download dialog too.
	const loadManifests = async (downloads: SteamDownloadConfig[]) => {
		const run = ++manifestRun.current;
		setManifestData([]);
		for (const dl of downloads) {
			const manifest = await auth
				.withAccount(needsAccount(dl), (account) =>
					fetchManifest(
						dl.manifestId,
						dl.appId,
						dl.depotId,
						dl.branch,
						dl.files,
						account,
					),
				)
				.catch(async (err) => {
					// The dialog moved on to another variant; not its problem
					if (run !== manifestRun.current) return;
					closeDialog("download-dialog");
					if (isSignInCancelled(err)) return;
					await showError(err, {
						defaultKey: "errors.manifest.fetch_failed",
						params: { game },
					});
				});
			if (run !== manifestRun.current) return;
			if (!manifest) {
				setManifestData([]);
				return;
			}
			setManifestData((prev) => [
				...prev.filter((m) => m !== manifestFor(prev, dl)),
				manifest,
			]);
		}
	};

	// The totals for the downloads of the variant shown, as far as known
	const estimate = (
		steamDownloads: SteamDownloadConfig[],
		otherDownloads: DownloadConfig[],
		diskSpace: DiskSpace | null | undefined,
		// What the registry says the instance takes once installed
		instanceSize?: number,
	) => {
		const manifestReady =
			manifestData.length === steamDownloads.length &&
			steamDownloads.every((d) => manifestFor(manifestData, d));
		// Undefined while still being read
		const probed = otherDownloads.map((d) => probedSizes[downloadKey(d)]);
		const probesDone = probed.every((size) => size !== undefined);
		// A size that could not be read leaves both totals open-ended,
		// unless the registry gives the one on disk
		const sizeUnknown = probed.some((size) => size === null);
		const diskUnknown = instanceSize === undefined && sizeUnknown;
		const downloadBytes =
			manifestData.reduce((a, c) => a + c.totalCompressedSize, 0) +
			probed.reduce((a, c) => a + (c?.download ?? 0), 0);
		const diskBytes =
			instanceSize ??
			manifestData.reduce((a, c) => a + c.totalUncompressedSize, 0) +
				probed.reduce((a, c) => a + (c?.disk ?? 0), 0);
		const diskEstimated =
			instanceSize === undefined && probed.some((size) => size?.estimated);
		// What is known of it, at least
		const notEnoughSpace = !!diskSpace && diskSpace.availableBytes <= diskBytes;
		return {
			manifestReady,
			probesDone,
			sizeUnknown,
			diskUnknown,
			downloadBytes,
			diskBytes,
			diskEstimated,
			notEnoughSpace,
		};
	};

	return {
		manifestData,
		probedSizes,
		reset,
		loadSizes,
		loadManifests,
		estimate,
	};
};

type DownloadEstimate = ReturnType<typeof useDownloadEstimate>;

export type { DownloadEstimate };
export default useDownloadEstimate;
