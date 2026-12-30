import { RiArrowGoBackLine, RiPaletteLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { platform } from "@tauri-apps/plugin-os";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useParams } from "wouter";
import { openGameLook } from "#components/dialogs/gameLook.js";
import ArgsEditor from "#components/launch/args.js";
import EnvEditor from "#components/launch/env.js";
import LaunchPresets from "#components/launch/presets.js";
import { useApp } from "#components/providers/instance.js";
import { useAppSettings } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import {
	draftScope,
	PendingBar,
	useDraft,
} from "#components/settings/draft.js";
import GamesFolderHint from "#components/settings/gamesFolder.js";
import { useFolderTool, useGamesFolderOf } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import { PathField } from "#components/ui/field.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { appInstallDir, toolGamesDir } from "#lib/instance/dirs.js";
import { hostOs } from "#lib/instance/variants.js";
import { INSTALL_DIR } from "#lib/launch/env.js";
import { effectiveArgsMode, registryArgs } from "#lib/launch/options.js";
import { isOwnGame } from "#lib/library/own.js";
import { usePreferences } from "#lib/settings/preferences.js";
import { openPath } from "#lib/system/open.js";
import { needsGamesFolder } from "#lib/tools/core.js";

const AppSettingsSection = () => {
	const { appId, instanceId } = useParams<{
		appId: string;
		instanceId: string;
	}>();
	const appData = useApp(appId);
	const { settings, loading, update } = useAppSettings(appId);
	const { toolOf } = useRegistry();
	const tool = toolOf(appId);
	const gamesFolderOf = useGamesFolderOf();
	// The tool whose games folder the game always goes into
	const folderTool = useFolderTool()(appId ?? "", instanceId);
	const preferences = usePreferences();
	const t = useTranslations();
	const { showError } = useErrors();
	const os = platform();

	// Edits wait in a draft until applied; see components/settings/draft
	const draft = useDraft(draftScope(appId, instanceId, "app"), {
		launchArgs: settings.launchArgs ?? "",
		argsMode: effectiveArgsMode(settings.launchArgs, settings.argsMode),
		env: settings.env ?? "",
		// Empty: the launcher's folder, see appInstallDir
		defaultInstallPath: settings.defaultInstallPath ?? "",
		// A tool's; empty: Games next to it, see toolGamesDir
		gamesPath: settings.gamesPath ?? "",
	});
	const [applying, setApplying] = useState(false);

	// The folder new installs go to, with the edited choice
	const chosenPath = draft.value("defaultInstallPath");
	const [defaultPath, setDefaultPath] = useState("");
	useEffect(() => {
		if (!appId || !preferences.ready) return;
		gamesFolderOf(appId, preferences.storage, instanceId)
			.then((games) =>
				appInstallDir(
					appId,
					{ ...settings, defaultInstallPath: chosenPath || undefined },
					preferences.storage,
					games,
				),
			)
			.then(setDefaultPath)
			.catch((err) => console.warn("Finding the install folder failed:", err));
	}, [
		settings,
		chosenPath,
		preferences.ready,
		preferences.storage,
		appId,
		instanceId,
		gamesFolderOf,
	]);

	// A tool's games folder, with the edited choices
	const chosenGames = draft.value("gamesPath");
	const [gamesFolder, setGamesFolder] = useState("");
	const isTool = !!tool;
	useEffect(() => {
		if (!appId || !isTool || !preferences.ready) return;
		toolGamesDir(
			appId,
			{
				...settings,
				defaultInstallPath: chosenPath || undefined,
				gamesPath: chosenGames || undefined,
			},
			preferences.storage,
		)
			.then(setGamesFolder)
			.catch((err) => console.warn("Finding the games folder failed:", err));
	}, [
		settings,
		chosenPath,
		chosenGames,
		isTool,
		preferences.ready,
		preferences.storage,
		appId,
	]);

	if (!appId || !appData) return null;

	const handleChangeInstallPath = async () => {
		const chosen = await open({
			directory: true,
			recursive: true,
			defaultPath: defaultPath || undefined,
		});
		if (chosen) draft.set("defaultInstallPath", chosen as string);
	};

	const handleChangeGamesPath = async () => {
		const chosen = await open({
			directory: true,
			recursive: true,
			defaultPath: gamesFolder || undefined,
		});
		if (chosen) draft.set("gamesPath", chosen as string);
	};

	const handleApply = async () => {
		if (!draft.count) return;
		const changes = draft.changes;
		setApplying(true);
		try {
			await update({
				...("launchArgs" in changes && {
					launchArgs: changes.launchArgs || undefined,
				}),
				...(("launchArgs" in changes || "argsMode" in changes) && {
					argsMode:
						changes.argsMode ??
						// Stored arguments without a mode replaced the ones before
						// them; cleared, they give those back, as they used to
						(settings.argsMode === undefined && !changes.launchArgs?.trim()
							? "append"
							: draft.value("argsMode")),
				}),
				...("env" in changes && {
					env: changes.env?.trim() ? changes.env : undefined,
				}),
				...("defaultInstallPath" in changes && {
					defaultInstallPath: changes.defaultInstallPath || undefined,
				}),
				...("gamesPath" in changes && {
					gamesPath: changes.gamesPath || undefined,
				}),
			});
			draft.applied(changes);
		} catch (err) {
			await showError(err);
		} finally {
			setApplying(false);
		}
	};

	return (
		<div className="flex flex-col gap-6">
			<SettingsSection
				title={t("settings.sections.launch")}
				footer={os === "linux" ? t("settings.app.proton_hint") : undefined}
			>
				<SettingField
					label={t("settings.app.args.label")}
					hint={t("settings.app.args.hint")}
					htmlFor="app-args"
				>
					<ArgsEditor
						id="app-args"
						value={draft.value("launchArgs")}
						onChange={(args) => draft.set("launchArgs", args)}
						mode={draft.value("argsMode")}
						onModeChange={(mode) => draft.set("argsMode", mode)}
						defaults={
							// The app's own, for this system; {installDir} stays as written
							registryArgs(
								appData.launch?.args,
								hostOs() ?? "windows",
								INSTALL_DIR,
							)
						}
						disabled={loading}
					/>
				</SettingField>
				<SettingField
					label={t("settings.app.env.label")}
					hint={t("settings.app.env.hint")}
					htmlFor="app-env"
				>
					<EnvEditor
						id="app-env"
						placeholder="LD_PRELOAD=/absolute/path/to/library.so"
						value={draft.value("env")}
						onChange={(env) => draft.set("env", env)}
						disabled={loading}
					/>
				</SettingField>
				<SettingField
					label={t("settings.instance.preset.label")}
					hint={t("settings.app.presets.hint")}
				>
					<LaunchPresets
						appId={appId}
						app={appData}
						os={undefined}
						current={{
							args: draft.value("launchArgs"),
							env: draft.value("env"),
						}}
						disabled={loading}
					/>
				</SettingField>
			</SettingsSection>

			{!isOwnGame(appId) && (
				<SettingsSection title={t("settings.sections.install")}>
					<SettingField
						label={t("settings.app.directory.label")}
						hint={
							folderTool ? (
								<GamesFolderHint tool={folderTool} />
							) : (
								t("settings.app.directory.hint")
							)
						}
					>
						<PathField
							value={defaultPath}
							onPick={folderTool ? undefined : handleChangeInstallPath}
							onOpen={
								chosenPath && !folderTool
									? () => openPath(chosenPath)
									: undefined
							}
							openLabel={t("common.open")}
							disabled={loading}
						/>
						{chosenPath && !folderTool && (
							<Button
								variant="ghost"
								size="sm"
								className="w-fit"
								onClick={() => draft.set("defaultInstallPath", "")}
							>
								<RiArrowGoBackLine className="size-4" />
								{t("settings.app.directory.clear")}
							</Button>
						)}
					</SettingField>
					{tool && (
						<SettingField
							label={t("settings.app.games_directory.label")}
							hint={
								needsGamesFolder(tool)
									? t("settings.app.games_directory.hint")
									: t("settings.app.games_directory.hint_any")
							}
						>
							<PathField
								value={gamesFolder}
								onPick={handleChangeGamesPath}
								onOpen={chosenGames ? () => openPath(chosenGames) : undefined}
								openLabel={t("common.open")}
								disabled={loading}
							/>
							{chosenGames && (
								<Button
									variant="ghost"
									size="sm"
									className="w-fit"
									onClick={() => draft.set("gamesPath", "")}
								>
									<RiArrowGoBackLine className="size-4" />
									{t("settings.app.directory.clear")}
								</Button>
							)}
						</SettingField>
					)}
				</SettingsSection>
			)}

			{!tool && (
				<SettingsSection title={t("look.title")}>
					<SettingRow
						label={
							BRAND.customArtwork
								? t("look.label")
								: t("look.label_no_pictures")
						}
						hint={t("look.hint")}
					>
						<Button size="sm" onClick={() => openGameLook(appData)}>
							<RiPaletteLine />
							{t("look.edit")}
						</Button>
					</SettingRow>
				</SettingsSection>
			)}

			<PendingBar
				count={draft.count}
				applying={applying}
				onDiscard={draft.discard}
				onApply={handleApply}
			/>
		</div>
	);
};

export default AppSettingsSection;
