import { RiFolderTransferLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { openMoveGames } from "#components/dialogs/moveGames.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import { SettingRow } from "#components/ui/settings.js";
import { isPending } from "#schema/download.js";

/** Settings → Launcher: moves several installed games at once. */
const MoveGamesRow = () => {
	const t = useTranslations();
	const { entries } = useLibrary();
	const { downloadState } = useDownload();
	const moving = downloadState.filter(
		(item) => isPending(item) && item.moveTo,
	).length;
	if (!entries.length) return null;
	return (
		<SettingRow
			label={t("move.games.label")}
			hint={
				moving
					? t("move.games.moving", { count: moving })
					: t("move.games.hint")
			}
		>
			<Button size="sm" onClick={() => openMoveGames()}>
				<RiFolderTransferLine />
				{t("move.games.open")}
			</Button>
		</SettingRow>
	);
};

export default MoveGamesRow;
