import { open } from "@tauri-apps/plugin-dialog";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { PathField } from "#components/ui/field.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import { openPath } from "#lib/system/open.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";
import MoveGamesRow from "#pages/settings/sections/moveGames.js";

/** Where new games go, and moving the ones there are, and what takes space. */
const InstallFolderSection = ({
	draft,
	storage,
	onStorage,
}: {
	draft: LauncherDraft;
	storage: string;
	onStorage: () => void;
}) => {
	const t = useTranslations();

	return (
		<SettingsSection title={t("settings.sections.install")}>
			<SettingField
				label={t("settings.global.install_path.label")}
				hint={t("settings.launcher.directory.hint")}
			>
				<PathField
					value={draft.value("storage")}
					onPick={async () => {
						const chosen = await open({
							title: t("settings.global.install_path.modal"),
							directory: true,
							recursive: true,
							defaultPath: draft.value("storage") || undefined,
						});
						if (chosen) draft.set("storage", chosen as string);
					}}
					onOpen={
						draft.value("storage")
							? () => openPath(draft.value("storage"))
							: undefined
					}
					openLabel={t("common.open")}
				/>
			</SettingField>
			<MoveGamesRow storage={storage} />
			<SettingRow
				label={t("settings.storage.title")}
				hint={t("settings.storage.hint")}
			>
				<Button size="sm" onClick={onStorage}>
					{t("settings.storage.open")}
				</Button>
			</SettingRow>
		</SettingsSection>
	);
};

export default InstallFolderSection;
