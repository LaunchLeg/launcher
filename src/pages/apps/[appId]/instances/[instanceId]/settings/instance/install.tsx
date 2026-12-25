import {
	RiFolderTransferLine,
	RiLoopRightLine,
	RiPencilLine,
} from "@remixicon/react";
import { join } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import { platform } from "@tauri-apps/plugin-os";
import { useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import MoveGameDialog, {
	MOVE_GAME_DIALOG,
} from "#components/dialogs/moveGame.js";
import { openOwnGame } from "#components/dialogs/ownGame.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import GamesFolderHint from "#components/settings/gamesFolder.js";
import useFolderSizes from "#components/shell/sizes.js";
import { useFolderTool } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import { openDialog } from "#components/ui/dialog.js";
import { PathField } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import { bytesToSize } from "#lib/core/utils.js";
import { isInside, moveJobs, samePath } from "#lib/instance/move.js";
import { isFreshFolder } from "#lib/instance/unfinished.js";
import { OS_NAMES } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { openPath } from "#lib/system/open.js";
import { runningAs } from "#lib/tools/target.js";
import ChoiceRows from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/choices.js";
import type { InstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import {
	type GameFiles,
	useDefaultInstallPath,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/files.js";
import type { MoveJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface InstallSectionProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	// The installed variant, and the file it starts
	variant: Os | undefined;
	executable: string | undefined;
	files: GameFiles;
	draft: InstanceDraft;
	gameRunning: boolean;
	// A new folder is used only once it is applied, so Verify and Uninstall,
	// which act on the folder in use, wait for it
	folderPending: boolean;
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
	// Another folder is being picked: a question about this one ends
	onFolderChange: () => void;
}

/** The game's files: what they are, where they are, and checking them. */
const InstallSection = ({
	target,
	entry,
	variant,
	executable,
	files,
	draft,
	gameRunning,
	folderPending,
	blockedByRunningGame,
	onFolderChange,
}: InstallSectionProps) => {
	const { appId, instanceId, appData } = target;
	const t = useTranslations();
	const { entries } = useLibrary();
	const { move } = useDownload();
	const { apps, tools } = useRegistry();
	const { path: defaultInstallPath, gamesDir } = useDefaultInstallPath(
		appId,
		instanceId,
	);
	// A game whose tool requires its games folder stays in it. One from before
	// that was so, or from before the folder changed, can be moved there.
	const tool = useFolderTool()(appId, instanceId);
	const outsideGames =
		!!tool && !!gamesDir && !isInside(draft.value("installPath"), gamesDir);
	const os = platform();

	// The folder just picked for the game, waiting for whether its files move
	const [moveTo, setMoveTo] = useState<
		{ folder: string; job: MoveJob } | undefined
	>(undefined);
	const size = useFolderSizes([entry.installPath]).get(entry.installPath);

	// Only picks the folder: it is used once the change is applied
	const handleChangeInstallPath = async () => {
		const chosen = await open({
			directory: true,
			recursive: true,
			defaultPath:
				draft.value("installPath") || defaultInstallPath || undefined,
		});
		if (!chosen || !files.validDir(chosen)) return;
		onFolderChange();
		// The files can go along, unless there are none or the folder picked
		// has the game already. What can't be read is asked about: the move
		// itself checks both folders again.
		const hasGame =
			!!executable &&
			(await exists(await join(chosen, executable)).catch(() => false));
		if (
			samePath(chosen, entry.installPath) ||
			hasGame ||
			(await isFreshFolder(entry.installPath))
		) {
			draft.set("installPath", chosen as string);
			return;
		}
		const [job] = moveJobs([appData], [entry], chosen, undefined, (moved) =>
			runningAs(apps, tools, entries, moved),
		);
		// A folder with something in it gets one of its own for the game
		const to = (await isFreshFolder(chosen)) ? chosen : job.to;
		// Rendered with the folder set first
		flushSync(() => setMoveTo({ folder: chosen, job: { ...job, to } }));
		openDialog(MOVE_GAME_DIALOG);
	};

	// Files move right away; other settings not applied yet wait as they are
	const handleMove = async (job: MoveJob) => {
		if (await blockedByRunningGame()) return;
		// A folder picked before and not applied is not wanted any more
		draft.set("installPath", entry.installPath);
		// Reported by the queue
		move(job).catch(() => {});
	};

	const handleVerify = async () => {
		if (
			!variant ||
			!files.supported ||
			files.delisted ||
			folderPending ||
			(await blockedByRunningGame()) ||
			!(await files.savesKept(entry, "verify"))
		)
			return;
		files.startVerify(entry, variant);
	};

	const handleMoveToGames = async () => {
		if (!gamesDir) return;
		onFolderChange();
		const [job] = moveJobs([appData], [entry], gamesDir, undefined, (moved) =>
			runningAs(apps, tools, entries, moved),
		);
		if (!job) return;
		// No files to take along
		if (await isFreshFolder(entry.installPath))
			draft.set("installPath", job.to);
		else await handleMove(job);
	};

	return (
		<>
			{moveTo && (
				<MoveGameDialog
					game={appData.name}
					folder={moveTo.folder}
					target={moveTo.job.to}
					onMove={() => handleMove(moveTo.job)}
					onPoint={() => draft.set("installPath", moveTo.folder)}
				/>
			)}
			<SettingsSection
				title={t("settings.sections.files")}
				footer={gameRunning ? t("settings.instance.running") : undefined}
			>
				{entry.own && (
					<SettingRow
						label={t("library.own.edit")}
						hint={t("library.own.edit_hint")}
					>
						<Button
							size="sm"
							disabled={gameRunning}
							onClick={() => openOwnGame(entry)}
						>
							<RiPencilLine />
							{t("library.own.change")}
						</Button>
					</SettingRow>
				)}
				{/* Only Linux can have either the native or the Windows files */}
				{os === "linux" && variant && (
					<SettingRow
						label={t("settings.instance.variant.label")}
						hint={t("settings.instance.variant.hint")}
					>
						<span className="text-[13px] text-fg-subtle">
							{variant === "linux"
								? t("version.variant.native", { os: OS_NAMES.linux })
								: t("version.variant.proton")}
						</span>
					</SettingRow>
				)}
				<ChoiceRows
					target={target}
					entry={entry}
					variant={variant}
					files={files}
					gameRunning={gameRunning}
					folderPending={folderPending}
					blockedByRunningGame={blockedByRunningGame}
				/>
				<SettingField
					label={t("settings.instance.directory.label")}
					hint={
						tool ? (
							<GamesFolderHint tool={tool} />
						) : entry.own ? undefined : (
							t("settings.instance.directory.hint")
						)
					}
				>
					<PathField
						value={draft.value("installPath")}
						onPick={tool || entry.own ? undefined : handleChangeInstallPath}
						onOpen={() => openPath(draft.value("installPath"))}
						openLabel={t("common.open")}
						disabled={gameRunning}
					/>
				</SettingField>
				{outsideGames && (
					<SettingRow
						label={t("settings.instance.directory.outside.label")}
						hint={t("settings.instance.directory.outside.hint", {
							tool: tool.name,
						})}
					>
						<Button
							size="sm"
							title={defaultInstallPath}
							disabled={gameRunning}
							onClick={handleMoveToGames}
						>
							<RiFolderTransferLine />
							{t("settings.instance.directory.outside.move")}
						</Button>
					</SettingRow>
				)}
				<SettingRow
					label={t("settings.instance.size")}
					hint={
						<span className="tabular-nums">
							{size ? bytesToSize(size) : t("cards.measuring")}
						</span>
					}
				/>
				{/* Nothing brings a game the player added */}
				{!entry.own && (
					<>
						<SettingRow
							label={t("settings.instance.updates.label")}
							hint={t("settings.instance.updates.hint")}
							htmlFor="instance-updates"
						>
							<Select
								id="instance-updates"
								className="w-48"
								value={draft.value("updates")}
								options={(["", "auto", "notify", "never"] as const).map(
									(policy) => ({
										value: policy,
										label: policy
											? t(`updates.policy.${policy}`)
											: t("settings.instance.updates.default"),
									}),
								)}
								onChange={(policy) => draft.set("updates", policy)}
							/>
						</SettingRow>
						<SettingRow
							label={t("settings.instance.verify_label")}
							hint={
								files.delisted
									? t("settings.instance.verify_unlisted")
									: files.supported
										? t("settings.instance.verify_hint")
										: t("version.unsupported.hint")
							}
						>
							<Button
								size="sm"
								onClick={handleVerify}
								disabled={
									gameRunning ||
									folderPending ||
									files.delisted ||
									!files.supported
								}
							>
								<RiLoopRightLine />
								{files.supported
									? t("settings.instance.verify")
									: t("version.unsupported.button")}
							</Button>
						</SettingRow>
					</>
				)}
			</SettingsSection>
		</>
	);
};

export default InstallSection;
