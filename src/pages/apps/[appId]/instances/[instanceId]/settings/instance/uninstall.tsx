import { RiCheckLine, RiCloseLine, RiDeleteBinLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useToolGames } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { uninstallEntry } from "#lib/instance/uninstall.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { InstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import type { GameFiles } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/files.js";
import type { LibraryEntry } from "#schema/library.js";

/**
 * "game": asked to uninstall; "folder": the folder turned out not to hold
 * the game, so deleting it is asked about again
 */
type UninstallQuestion = false | "game" | "folder";

interface UninstallSectionProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	files: GameFiles;
	draft: InstanceDraft;
	confirmUninstall: UninstallQuestion;
	setConfirmUninstall: (question: UninstallQuestion) => void;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
}

/** Deleting the game, last on the page and apart from the rest. */
const UninstallSection = ({
	target: { appId, instanceId, appData },
	entry,
	files: { savesKept },
	draft,
	confirmUninstall,
	setConfirmUninstall,
	gameRunning,
	folderPending,
	blockedByRunningGame,
}: UninstallSectionProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { entries, removeEntry } = useLibrary();
	// A tool's games stay when it goes, but can't start
	const { toolOf } = useRegistry();
	const toolGames = useToolGames();
	const isTool = !!toolOf(appId);

	// `force`: the user confirmed deleting a folder without the game in it
	const handleUninstall = async (force: boolean) => {
		if (folderPending || (await blockedByRunningGame())) return;
		if (!entry.own && !(await savesKept(entry, "uninstall"))) return;
		try {
			await uninstallEntry(appData, entry, { entries, removeEntry }, { force });
		} catch (err) {
			const error = toLauncherError(err, "errors.launcher.uninstall_failed");
			if (error.key === "errors.launcher.uninstall_not_game" && !force) {
				setConfirmUninstall("folder");
				return;
			}
			setConfirmUninstall(false);
			await showError(error);
			return;
		}
		setConfirmUninstall(false);
		// Nothing left to apply them to
		draft.discard();
		navigate(entry.own ? "/library" : `/apps/${appId}/instances/${instanceId}`);
	};

	return (
		<SettingsSection
			title={
				entry.own
					? t("library.own.remove.label")
					: t("settings.sections.uninstall")
			}
		>
			{confirmUninstall ? (
				<div className="flex flex-row flex-wrap items-center gap-1.5 px-3 py-2">
					<span className="px-1 text-[13px] text-danger-fg">
						{confirmUninstall === "folder"
							? t("settings.instance.uninstall_not_game", {
									path: entry.installPath,
								})
							: isTool
								? t("settings.instance.uninstall_tool", {
										count: toolGames(appId).length,
									})
								: entry.own
									? t("library.own.remove.confirm")
									: t("settings.instance.uninstall_confirm")}
					</span>
					<Button
						variant="danger"
						size="sm"
						onClick={() => handleUninstall(confirmUninstall === "folder")}
					>
						<RiCheckLine className="size-4" />
						{t("common.confirm")}
					</Button>
					<Button
						variant="ghost"
						size="sm"
						onClick={() => setConfirmUninstall(false)}
					>
						<RiCloseLine className="size-4" />
						{t("common.cancel")}
					</Button>
				</div>
			) : (
				<SettingRow
					label={
						entry.own
							? t("library.own.remove.label")
							: t("settings.instance.uninstall.label")
					}
					hint={
						entry.own
							? t("library.own.remove.hint")
							: t("settings.instance.uninstall.hint")
					}
				>
					<Button
						variant="destructive"
						size="sm"
						onClick={() => setConfirmUninstall("game")}
						disabled={gameRunning || folderPending}
					>
						<RiDeleteBinLine className="size-4" />
						{entry.own
							? t("library.own.remove.button")
							: t("version.uninstall.button")}
					</Button>
				</SettingRow>
			)}
		</SettingsSection>
	);
};

export type { UninstallQuestion };
export default UninstallSection;
