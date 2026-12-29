import { RiHistoryLine } from "@remixicon/react";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useCloud } from "#components/providers/cloud.js";
import { useAppSettings } from "#components/providers/library.js";
import { useSaves } from "#components/providers/saves.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { fetchNewerSaves } from "#lib/cloud/client.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	newerBackup,
	restoreBackup,
	type SaveBackup,
	type SavesRequest,
} from "#lib/instance/saves.js";
import type { LibraryEntry } from "#schema/library.js";

const DIALOG = "newer-saves-dialog";

/**
 * Before a launch, asks which saves to play with when another computer left
 * newer ones in a shared backups folder or the cloud. `offerSaves` resolves false when the
 * question is closed or the saves could not be restored: nothing launches.
 * `savesDialog` is the question, to render with the page. With `onAsk` it is
 * called in place of the question, and nothing launches.
 */
const useNewerSaves = (appId: string, onAsk?: () => void) => {
	const t = useTranslations();
	const language = useLocale();
	const { showError } = useErrors();
	const { requestFor } = useSaves();
	const { savesOn } = useCloud();
	const { settings } = useAppSettings(appId);
	const [offer, setOffer] = useState<{
		backup: SaveBackup;
		request: SavesRequest;
	}>();
	const [restoring, setRestoring] = useState(false);
	const answer = useRef<((go: boolean) => void) | undefined>(undefined);

	const decide = (go: boolean) => {
		const resolve = answer.current;
		// Cleared first: closing the dialog answers again, with false
		answer.current = undefined;
		closeDialog(DIALOG);
		resolve?.(go);
	};
	const offerSaves = async (entry: LibraryEntry) => {
		const request = requestFor(entry);
		// Newer ones it has but can't give: the player learns, and still plays
		if (request && savesOn)
			await fetchNewerSaves(request).catch((err) => showError(err));
		const backup = request && (await newerBackup(request));
		if (!request || !backup) return true;
		if (onAsk) {
			onAsk();
			return false;
		}
		setOffer({ backup, request });
		return new Promise<boolean>((resolve) => {
			answer.current = resolve;
			openDialog(DIALOG);
		});
	};
	const restore = async () => {
		if (!offer) return;
		setRestoring(true);
		try {
			await restoreBackup(offer.request, offer.backup.file, settings);
			decide(true);
		} catch (err) {
			await showError(err);
		} finally {
			setRestoring(false);
		}
	};

	const savesDialog = (
		<Dialog
			id={DIALOG}
			width="md"
			title={t("saves.newer.title")}
			description={
				offer &&
				t("saves.newer.description", {
					computer: offer.backup.computer || t("saves.newer.unnamed"),
					date: new Date(
						offer.backup.saved ?? offer.backup.created,
					).toLocaleString(language, {
						dateStyle: "medium",
						timeStyle: "short",
					}),
				})
			}
			dismissible={!restoring}
			onClose={() => decide(false)}
		>
			<div className="flex flex-row flex-wrap justify-end gap-2">
				<Button size="sm" disabled={restoring} onClick={() => decide(true)}>
					{t("saves.newer.keep")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					disabled={restoring}
					onClick={restore}
				>
					<RiHistoryLine />
					{t("saves.newer.restore")}
				</Button>
			</div>
		</Dialog>
	);

	return { offerSaves, savesDialog };
};

export default useNewerSaves;
