import {
	RiCheckLine,
	RiCloseLine,
	RiFolderOpenLine,
	RiPlayLine,
	RiRestartLine,
} from "@remixicon/react";
import { homeDir } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { exists } from "@tauri-apps/plugin-fs";
import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { protonChoice, resetPrefix } from "#lib/launch/compat.js";
import { type PrefixTool, runPrefixTool } from "#lib/launch/game.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	envRecord,
	resolveLaunchOptions,
	userLaunchInputs,
} from "#lib/launch/resolve.js";
import { enabledMods, modLaunches } from "#lib/mods/core.js";
import { openPath } from "#lib/system/open.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface PrefixSectionProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	variant: Os | undefined;
	executable: string | undefined;
	// The app-wide environment variables, from its settings
	appSettings: AppSettings;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
	// The prefix folder field, as edited in the instance's draft
	prefix: { value: string; pending: boolean; set: (folder: string) => void };
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
	// Backs up the saves in it; false, and shown why, when that failed
	savesKept: () => Promise<boolean>;
}

/**
 * The Wine prefix of a Windows game run through Proton on Linux: its
 * folder, and winecfg, winetricks and a reset run in it.
 */
const PrefixSection = ({
	target: { appId, instanceId, appData, instanceData },
	entry,
	variant,
	executable,
	appSettings,
	gameRunning,
	folderPending,
	prefix,
	blockedByRunningGame,
	savesKept,
}: PrefixSectionProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	// The prefix tool running now; one at a time
	const [prefixTool, setPrefixTool] = useState<PrefixTool | "reset">();
	const [verbs, setVerbs] = useState("");
	const [confirmReset, setConfirmReset] = useState(false);

	const prefixBlocked =
		gameRunning ||
		!!prefixTool ||
		prefix.pending ||
		folderPending ||
		!executable;

	const handlePrefixTool = async (tool: PrefixTool) => {
		if (!entry || !executable || prefixBlocked) return;
		setPrefixTool(tool);
		try {
			const variantOs = variant ?? "windows";
			await runPrefixTool(entry.installPath, executable, tool, {
				verbs: tool === "winetricks" ? verbs : undefined,
				// What the game itself gets, so the tools see it the same way
				env: envRecord(
					resolveLaunchOptions({
						app: appData,
						instance: instanceData,
						os: variantOs,
						installDir: entry.installPath,
						mods: modLaunches(
							enabledMods(appData, instanceData, entry, variantOs),
							entry,
							variantOs,
							entry.installPath,
						),
						user: userLaunchInputs(appSettings, entry),
					}),
				),
				proton: await protonChoice(entry),
				logName: `${appId}-${instanceId}-${tool}`,
				onFailure: (error) => {
					showError(error);
				},
				onExit: () => setPrefixTool(undefined),
			});
		} catch (err) {
			setPrefixTool(undefined);
			await showError(err, { defaultKey: "errors.proton.prefix_tool_failed" });
		}
	};

	const handleResetPrefix = async () => {
		setConfirmReset(false);
		if (
			!entry ||
			!executable ||
			prefixBlocked ||
			(await blockedByRunningGame()) ||
			!(await savesKept())
		)
			return;
		setPrefixTool("reset");
		try {
			await resetPrefix(
				`${entry.installPath}/${executable}`,
				entry.installPath,
				entry.protonPrefix,
			);
		} catch (err) {
			await showError(err, { defaultKey: "errors.proton.reset_failed" });
		} finally {
			setPrefixTool(undefined);
		}
	};

	// The applied prefix folder, as the launch uses it
	const prefixFolder = async () => {
		if (!entry) return undefined;
		const custom = entry.protonPrefix?.trim();
		if (!custom)
			return [
				entry.installPath,
				...(executable ?? "").split("/").slice(0, -1),
				".proton",
			].join("/");
		return custom === "~" || custom.startsWith("~/")
			? `${await homeDir()}${custom.slice(1)}`
			: custom;
	};

	const handleOpenPrefix = async () => {
		try {
			const folder = await prefixFolder();
			if (!folder) return;
			if (!(await exists(folder))) {
				await showError("errors.proton.prefix_not_created");
				return;
			}
			await openPath(folder);
		} catch (err) {
			await showError(err);
		}
	};

	const handlePickPrefix = async () => {
		const chosen = await open({
			directory: true,
			defaultPath: prefix.value || entry?.installPath,
		});
		if (chosen) prefix.set(chosen as string);
	};

	return (
		<SettingsSection
			title={t("settings.instance.prefix.header")}
			footer={
				gameRunning
					? t("settings.instance.prefix.running")
					: prefix.pending
						? t("settings.instance.prefix.pending")
						: undefined
			}
		>
			<SettingField
				label={t("settings.instance.prefix.folder.label")}
				hint={t("settings.instance.prefix.folder.hint")}
				htmlFor="instance-prefix"
			>
				<div className="flex w-full flex-row gap-1.5">
					<TextInput
						id="instance-prefix"
						mono
						spellCheck={false}
						placeholder={[
							entry.installPath,
							...(executable ?? "").split("/").slice(0, -1),
							".proton",
						].join("/")}
						value={prefix.value}
						onChange={(e) => prefix.set(e.target.value)}
						disabled={gameRunning}
					/>
					<Button
						variant="secondary"
						size="sm"
						onClick={handlePickPrefix}
						disabled={gameRunning}
					>
						<RiFolderOpenLine className="size-4" />
						{t("settings.instance.prefix.choose")}
					</Button>
					<Button
						variant="secondary"
						size="sm"
						onClick={handleOpenPrefix}
						disabled={prefix.pending}
					>
						{t("common.open")}
					</Button>
				</div>
			</SettingField>
			<SettingRow
				label={t("settings.instance.prefix.winecfg.label")}
				hint={t("settings.instance.prefix.winecfg.hint")}
			>
				<Button
					variant="secondary"
					size="sm"
					onClick={() => handlePrefixTool("winecfg")}
					disabled={prefixBlocked}
				>
					<RiPlayLine className="size-4" />
					{t("settings.instance.prefix.winecfg.button")}
				</Button>
			</SettingRow>
			<SettingField
				label={t("settings.instance.prefix.winetricks.label")}
				hint={t("settings.instance.prefix.winetricks.hint")}
				htmlFor="instance-winetricks"
			>
				<div className="flex w-full flex-row gap-1.5">
					<TextInput
						id="instance-winetricks"
						mono
						spellCheck={false}
						placeholder="corefonts vcrun2022"
						value={verbs}
						onChange={(e) => setVerbs(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") handlePrefixTool("winetricks");
						}}
					/>
					<Button
						variant="secondary"
						size="sm"
						onClick={() => handlePrefixTool("winetricks")}
						disabled={prefixBlocked}
					>
						<RiPlayLine className="size-4" />
						{t("settings.instance.prefix.winetricks.button")}
					</Button>
				</div>
			</SettingField>
			<div className="flex flex-row flex-wrap items-center gap-1.5 px-3 py-2">
				{confirmReset ? (
					<div className="flex flex-row items-center gap-1.5">
						<span className="px-1 text-[13px] text-danger-fg">
							{t("settings.instance.prefix.reset.confirm")}
						</span>
						<Button variant="danger" size="sm" onClick={handleResetPrefix}>
							<RiCheckLine className="size-4" />
							{t("common.confirm")}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setConfirmReset(false)}
						>
							<RiCloseLine className="size-4" />
							{t("common.cancel")}
						</Button>
					</div>
				) : (
					<Button
						variant="destructive"
						size="sm"
						onClick={() => setConfirmReset(true)}
						disabled={prefixBlocked}
					>
						<RiRestartLine className="size-4" />
						{t("settings.instance.prefix.reset.button")}
					</Button>
				)}
			</div>
		</SettingsSection>
	);
};

export default PrefixSection;
