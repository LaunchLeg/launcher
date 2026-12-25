import { RiCloseLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import { PathField } from "#components/ui/field.js";
import { SettingField, SettingsSection } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { setBackupsFolder } from "#lib/instance/saves.js";
import { getSaveBackupsFolder } from "#lib/settings/preferences.js";
import { openPath } from "#lib/system/open.js";

/**
 * Where every game's save backups are kept. Acts right away, outside the
 * settings draft: the backups there are move along.
 */
const SaveBackupsSection = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { entries } = useLibrary();
	const [folder, setFolder] = useState<string>();
	const [moving, setMoving] = useState(false);

	useEffect(() => {
		getSaveBackupsFolder()
			.then(setFolder)
			.catch(() => {});
	}, []);

	const change = async (next: string | undefined) => {
		setMoving(true);
		try {
			await setBackupsFolder(
				next,
				entries.map((entry) => entry.installPath),
			);
			setFolder(next);
		} catch (err) {
			await showError(err);
		} finally {
			setMoving(false);
		}
	};

	return (
		<SettingsSection title={t("saves.title")}>
			<SettingField
				label={t("saves.backups_folder.label")}
				hint={
					moving
						? t("saves.backups_folder.moving")
						: t("saves.backups_folder.hint")
				}
				htmlFor="save-backups-folder"
			>
				<div className="flex flex-row gap-1.5">
					<PathField
						id="save-backups-folder"
						value={folder ?? ""}
						placeholder={t("saves.backups_folder.placeholder")}
						onPick={async () => {
							const chosen = await open({
								title: t("saves.backups_folder.modal"),
								directory: true,
								defaultPath: folder,
							});
							if (typeof chosen === "string") await change(chosen);
						}}
						onOpen={
							folder
								? () => openPath(folder).catch((err) => showError(err))
								: undefined
						}
						openLabel={t("common.open")}
						disabled={moving}
					/>
					{folder && (
						<Button
							variant="ghost"
							size="icon"
							title={t("saves.backups_folder.clear")}
							aria-label={t("saves.backups_folder.clear")}
							disabled={moving}
							onClick={() => change(undefined)}
						>
							<RiCloseLine />
						</Button>
					)}
				</div>
			</SettingField>
		</SettingsSection>
	);
};

export default SaveBackupsSection;
