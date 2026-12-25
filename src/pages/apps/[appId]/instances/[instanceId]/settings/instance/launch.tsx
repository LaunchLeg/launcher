import { platform } from "@tauri-apps/plugin-os";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import ArgsEditor from "#components/launch/args.js";
import EffectiveLaunch from "#components/launch/effective.js";
import EnvEditor from "#components/launch/env.js";
import LaunchPresets from "#components/launch/presets.js";
import ProtonPicker, { automaticName } from "#components/launch/proton.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import { launchFile } from "#lib/instance/variants.js";
import {
	RUNTIME_KINDS,
	registrySteamRuntime,
	useCompatStatus,
} from "#lib/launch/compat.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	argv,
	type LaunchInputs,
	resolveLaunchOptions,
	userLaunchInputs,
} from "#lib/launch/resolve.js";
import { enabledMods, modLaunches } from "#lib/mods/core.js";
import { getProtonTool } from "#lib/settings/preferences.js";
import { gameTool, TOOL_VERSION, toolsFor } from "#lib/tools/core.js";
import type { InstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type { Os, SteamRuntime } from "#schema/registry.js";

interface LaunchSectionProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	// The installed variant
	variant: Os | undefined;
	appSettings: AppSettings;
	draft: InstanceDraft;
}

/** How the game starts: arguments, variables, presets, and what it runs in. */
const LaunchSection = ({
	target: { appId, appData, instanceData },
	entry,
	variant,
	appSettings,
	draft,
}: LaunchSectionProps) => {
	const t = useTranslations();
	const { getEntry } = useLibrary();
	const { tools } = useRegistry();
	const os = platform();

	// The Proton builds found, and the launcher's default for the first option
	const compat = useCompatStatus();
	const [defaultTool, setDefaultTool] = useState<string>();
	useEffect(() => {
		if (!compat.linux) return;
		getProtonTool()
			.then(setDefaultTool)
			.catch(() => {});
	}, [compat.linux]);
	const defaultName = defaultTool
		? (compat.status?.tools.find((tool) => tool.path === defaultTool)?.name ??
			defaultTool)
		: automaticName(compat.status);

	// A game a tool opens runs as the tool, with the tool's own settings for
	// how it starts (see lib/launch/instance startInstance)
	const fileGame = !!launchFile(appData, instanceData);
	const ownProgram = !fileGame;
	const toolChoices = fileGame ? toolsFor(appData, tools, instanceData) : [];
	const toolInstalled = (toolId: string) => !!getEntry(toolId, TOOL_VERSION);
	// The tool it opens in when none is picked, and the one it opens in now
	const autoTool = gameTool(appData, tools, toolInstalled, {
		instance: instanceData,
	});
	const usedTool =
		toolChoices.find((tool) => tool.id === draft.value("tool")) ?? autoTool;

	// The launch as the draft has it, for the preview: the applied folder
	// and mods, the unapplied arguments, variables and presets
	const launchOs = variant ?? "windows";
	const launchDir = draft.value("installPath") || entry.installPath;
	const launchBase = {
		app: appData,
		instance: instanceData,
		os: launchOs,
		installDir: launchDir,
	};
	const effectiveInputs: LaunchInputs = {
		...launchBase,
		mods: modLaunches(
			enabledMods(appData, instanceData, entry, launchOs),
			entry,
			launchOs,
			launchDir,
		),
		user: {
			...userLaunchInputs(appSettings, entry),
			args: draft.value("launchArgs"),
			argsMode: draft.value("argsMode"),
			env: draft.value("env"),
			presetIds: draft.value("launchPresets"),
		},
	};
	// The arguments the instance's add to: the registry's and the app-wide ones
	const baseArgs = argv(
		resolveLaunchOptions({
			...launchBase,
			user: {
				appArgs: appSettings.launchArgs,
				appArgsMode: appSettings.argsMode,
				presetIds: [],
			},
		}),
	);

	// What each Steam Linux Runtime choice is called; the first follows the registry
	const runtimeName = (runtime: SteamRuntime) =>
		runtime === "none"
			? t("compat.runtime.none")
			: t(`compat.runtime.kind.${runtime}`);
	const runtimeOptions = [
		{
			value: "",
			label: t("settings.instance.runtime.registry", {
				name: runtimeName(registrySteamRuntime(appData, instanceData)),
			}),
		},
		...(["none", ...RUNTIME_KINDS] as const).map((runtime) => ({
			value: runtime,
			label: runtimeName(runtime),
		})),
	];

	return (
		<SettingsSection title={t("settings.sections.launch")}>
			<SettingField
				label={t("settings.instance.preset.label")}
				hint={t("settings.instance.preset.hint")}
			>
				<LaunchPresets
					appId={appId}
					app={appData}
					os={variant}
					picked={draft.value("launchPresets")}
					onChange={(ids) => draft.set("launchPresets", ids)}
					current={{
						args: draft.value("launchArgs"),
						env: draft.value("env"),
					}}
				/>
			</SettingField>
			<SettingField
				label={t("settings.instance.args.label")}
				hint={t("settings.instance.args.hint")}
				htmlFor="instance-args"
			>
				<ArgsEditor
					id="instance-args"
					value={draft.value("launchArgs")}
					onChange={(args) => draft.set("launchArgs", args)}
					mode={draft.value("argsMode")}
					onModeChange={(mode) => draft.set("argsMode", mode)}
					defaults={baseArgs}
				/>
			</SettingField>
			<SettingField
				label={t("settings.instance.env.label")}
				hint={t("settings.instance.env.hint")}
				htmlFor="instance-env"
			>
				<EnvEditor
					id="instance-env"
					placeholder="LD_PRELOAD=/absolute/path/to/library.so"
					value={draft.value("env")}
					onChange={(env) => draft.set("env", env)}
				/>
			</SettingField>
			<EffectiveLaunch inputs={effectiveInputs} />
			{fileGame && (
				<SettingRow
					label={t("settings.instance.tool.label")}
					hint={
						!usedTool
							? t("settings.instance.tool.none")
							: toolInstalled(usedTool.id)
								? t("settings.instance.tool.hint")
								: t("settings.instance.tool.missing", {
										tool: usedTool.name,
									})
					}
					htmlFor="instance-tool"
				>
					<Select
						id="instance-tool"
						className="w-56"
						value={draft.value("tool")}
						disabled={toolChoices.length < 2}
						options={[
							{
								value: "",
								label: t("settings.instance.tool.auto", {
									tool: autoTool?.name ?? "-",
								}),
							},
							...toolChoices.map((tool) => ({
								value: tool.id,
								label: tool.name,
							})),
						]}
						onChange={(toolId) => draft.set("tool", toolId)}
					/>
				</SettingRow>
			)}
			{ownProgram && os === "linux" && variant === "windows" && (
				<SettingRow
					label={t("settings.instance.proton.label")}
					hint={
						entry.protonVersion && !entry.protonTool
							? t("settings.instance.proton.legacy", {
									value: entry.protonVersion,
								})
							: t("settings.instance.proton.hint")
					}
					htmlFor="instance-proton"
				>
					<ProtonPicker
						id="instance-proton"
						value={draft.value("protonTool")}
						onChange={(path) => draft.set("protonTool", path)}
						emptyLabel={
							defaultName
								? t("compat.proton.default_named", { name: defaultName })
								: t("compat.proton.default")
						}
						status={compat.status}
						loading={compat.loading}
						onRefresh={compat.refresh}
					/>
				</SettingRow>
			)}
			{ownProgram && os === "linux" && (
				<SettingField
					label={t("settings.instance.wrapper.label")}
					hint={t("settings.instance.wrapper.hint")}
					htmlFor="instance-wrapper"
				>
					<TextInput
						id="instance-wrapper"
						mono
						spellCheck={false}
						placeholder="gamemoderun mangohud"
						value={draft.value("wrapper")}
						onChange={(e) => draft.set("wrapper", e.target.value)}
					/>
				</SettingField>
			)}
			{ownProgram && os === "linux" && variant === "linux" && (
				<SettingRow
					label={t("settings.instance.runtime.label")}
					hint={t("settings.instance.runtime.hint")}
					htmlFor="instance-runtime"
				>
					<Select
						id="instance-runtime"
						className="w-56"
						value={draft.value("steamRuntime")}
						options={runtimeOptions}
						onChange={(runtime) =>
							draft.set("steamRuntime", runtime as SteamRuntime | "")
						}
					/>
				</SettingRow>
			)}
		</SettingsSection>
	);
};

export default LaunchSection;
