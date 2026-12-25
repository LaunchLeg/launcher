import { RiSave3Line } from "@remixicon/react";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import { useAppSettings } from "#components/providers/library.js";
import { useTimeAgo } from "#components/shell/games.js";
import Button from "#components/ui/button.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	backupSaves,
	listBackups,
	type SaveBackup,
	type SavesRequest,
} from "#lib/instance/saves.js";
import Card from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";

interface SavesCardProps {
	request: SavesRequest;
	running: boolean;
}

/** When the saves were last backed up, and a button that does it now. */
const SavesCard = ({ request, running }: SavesCardProps) => {
	const t = useTranslations();
	const timeAgo = useTimeAgo();
	const { showError } = useErrors();
	const [, setLocation] = useLocation();
	const { appId } = request;
	const { settings } = useAppSettings(appId);
	const [backups, setBackups] = useState<SaveBackup[]>();
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string>();

	const refresh = useCallback(
		() =>
			listBackups(appId)
				.then(setBackups)
				.catch((err) => console.warn("Listing the backups failed:", err)),
		[appId],
	);
	// Again once a game ends: that can make a backup
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useEffect(() => {
		refresh();
	}, [refresh, running]);

	const backUp = async () => {
		setBusy(true);
		setNote(undefined);
		try {
			const made = await backupSaves(request, "manual", settings);
			setNote(
				!made
					? t("saves.found.none")
					: made.unchanged
						? t("saves.unchanged")
						: t("saves.made"),
			);
			await refresh();
		} catch (err) {
			await showError(err);
		} finally {
			setBusy(false);
		}
	};

	const last =
		backups?.length &&
		Math.max(...backups.map(({ created }) => new Date(created).getTime()));
	return (
		<Card
			icon={RiSave3Line}
			title={t("cards.names.saves")}
			label={t("cards.manage_saves")}
			onOpen={() => setLocation("/settings/instance")}
		>
			<span
				role="status"
				className="line-clamp-2 text-sm font-medium text-fg-strong"
			>
				{note ??
					(last
						? t("cards.last_backup", { time: timeAgo(last) })
						: backups && t("cards.no_backups"))}
			</span>
			<Button
				size="sm"
				className="pointer-events-auto mt-auto self-start"
				title={running ? t("saves.running") : t("saves.back_up")}
				disabled={busy || running}
				onClick={backUp}
			>
				<span className="truncate">{t("cards.back_up")}</span>
			</Button>
		</Card>
	);
};

export default SavesCard;
