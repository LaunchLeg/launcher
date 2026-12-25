import { useEffect } from "react";
import { useDownload } from "#components/providers/download.js";
import { closeDialog, openDialog } from "#components/ui/dialog.js";
import type { InstanceDownloads } from "#pages/apps/[appId]/instances/[instanceId]/hooks/downloads.js";
import { DownloadStatus } from "#schema/download.js";

const CANCEL_DOWNLOAD_DIALOG = "cancel-download-dialog";

interface CancelDownloadOptions {
	appId: string;
	instanceId: string;
	instanceDir: string | undefined;
	downloads: InstanceDownloads;
}

/** Cancelling what downloads into an instance, asked in a dialog first. */
const useCancelDownload = ({
	appId,
	instanceId,
	instanceDir,
	downloads: { activeDownload, failedDownload },
}: CancelDownloadOptions) => {
	const { cancel } = useDownload();

	// The cancel confirmation only stands while there is something to cancel:
	// once a patch runs or everything finished, cancelling would stop a patch
	// halfway or do nothing
	const cancellable = activeDownload
		? activeDownload.status !== DownloadStatus.Patching
		: !!failedDownload;
	useEffect(() => {
		if (!cancellable) closeDialog(CANCEL_DOWNLOAD_DIALOG);
	}, [cancellable]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the question is about the instance shown before
	useEffect(() => {
		closeDialog(CANCEL_DOWNLOAD_DIALOG);
	}, [appId, instanceId]);

	// A move that stops leaves the game where it was, and a copy from Steam
	// leaves nothing: no need to ask
	const askCancel = () => {
		if ((activeDownload?.moveTo || activeDownload?.copyFrom) && instanceDir)
			cancel(instanceDir);
		else openDialog(CANCEL_DOWNLOAD_DIALOG);
	};

	return { cancellable, askCancel };
};

export { CANCEL_DOWNLOAD_DIALOG };
export default useCancelDownload;
