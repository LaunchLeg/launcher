import { RiCloseLine, RiDeleteBinLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { deleteUnfinished, isUnfinished } from "#lib/instance/unfinished.js";

interface CancelDownloadDialogProps {
	id: string;
	// The game whose downloads stop, and the folder they go into
	game: string;
	installDir: string | undefined;
	// Called once the user confirmed. False: nothing is left to cancel (it
	// may have finished meanwhile), so nothing is stopped or deleted.
	onConfirm: () => boolean;
}

/**
 * Asks before stopping everything going into a game's folder. During a first
 * install it also offers to delete what was downloaded (see isUnfinished).
 * Open it with openDialog(id); the caller closes it once nothing is left to
 * cancel.
 */
const CancelDownloadDialog = ({
	id,
	game,
	installDir,
	onConfirm,
}: CancelDownloadDialogProps) => {
	const t = useTranslations();
	const { cancel, cancelAndRemove } = useDownload();
	const { entries, getEntry, removeEntry } = useLibrary();
	const { showError } = useErrors();
	const [deleteFiles, setDeleteFiles] = useState(false);

	const deletable = !!installDir && isUnfinished(entries, installDir);
	const deleting = deletable && deleteFiles;

	const confirm = async () => {
		closeDialog(id);
		if (!onConfirm() || !installDir) return;
		if (!deleting) {
			cancel(installDir);
			return;
		}
		try {
			await cancelAndRemove(installDir, () =>
				deleteUnfinished(entries, installDir, { getEntry, removeEntry }),
			);
		} catch (err) {
			await showError(err, {
				defaultKey: "errors.launcher.uninstall_failed",
				params: { game },
			});
		}
	};

	return (
		<Dialog
			id={id}
			width="md"
			title={t("version.download.cancel_confirm.header", { game })}
			description={
				deleting
					? t("version.download.cancel_confirm.description_delete")
					: t("version.download.cancel_confirm.description")
			}
			onClose={() => setDeleteFiles(false)}
		>
			{deletable && (
				<label className="flex cursor-pointer flex-row items-start gap-2.5 rounded-field border border-line-field bg-well px-3 py-2.5">
					<input
						type="checkbox"
						checked={deleteFiles}
						onChange={(event) => setDeleteFiles(event.target.checked)}
						className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent-400"
					/>
					<span className="flex min-w-0 flex-col gap-0.5">
						<span className="text-[13px] leading-5 text-fg">
							{t("version.download.cancel_confirm.delete.label")}
						</span>
						<span
							className="truncate font-mono text-[11px] text-fg-faint"
							title={installDir}
						>
							{installDir}
						</span>
					</span>
				</label>
			)}
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={() => closeDialog(id)}>
					{t("version.download.cancel_confirm.keep")}
				</Button>
				<Button variant="danger" size="sm" onClick={confirm}>
					{deleting ? <RiDeleteBinLine /> : <RiCloseLine />}
					{deleting
						? t("version.download.cancel_confirm.delete.button")
						: t("version.download.cancel")}
				</Button>
			</div>
		</Dialog>
	);
};

export default CancelDownloadDialog;
