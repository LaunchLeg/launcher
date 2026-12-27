import { RiAddLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import AddRegistryDialog from "#components/dialogs/addRegistry.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { applyLanguage } from "#components/providers/translation.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { PathField } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import {
	SettingField,
	SettingRow,
	settingsCard,
} from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { useDiskSpace, useErrors } from "#lib/core/hooks.js";
import { AVAILABLE_LANGUAGES, LANGUAGE_NAMES } from "#lib/core/i18n.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	setWelcomed,
	usePreferences,
	welcomePending,
} from "#lib/settings/preferences.js";

const WELCOME_DIALOG = "welcome-dialog";
const REGISTRY_DIALOG = "welcome-registry-dialog";

type Step = "language" | "folder" | "registry";

/**
 * The launcher's first start: its language, the folder for games, and a
 * registry where there are no games yet. Each step can be skipped, and
 * closing it skips them all. Mounted once, in the app.
 */
const WelcomeDialog = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { apps, loading } = useRegistry();
	const { loading: libraryLoading } = useLibrary();
	const { language, storage, setLanguage, setStorage } = usePreferences();
	// Undefined until it is known to be the first start
	const [steps, setSteps] = useState<Step[]>();
	const [at, setAt] = useState(0);
	const space = useDiskSpace(steps ? (storage ?? undefined) : undefined);

	const ready = !loading && !libraryLoading;
	// biome-ignore lint/correctness/useExhaustiveDependencies: asked once, when the pages can show
	useEffect(() => {
		if (!ready) return;
		welcomePending()
			.then((pending) => {
				if (!pending) return;
				setSteps([
					"language",
					"folder",
					...(BRAND.customRegistries && !apps.length
						? (["registry"] as const)
						: []),
				]);
			})
			.catch((err) => console.warn("Reading the first start failed:", err));
	}, [ready]);
	useEffect(() => {
		if (steps) openDialog(WELCOME_DIALOG);
	}, [steps]);

	if (!steps) return null;
	const step = steps[at];
	const last = at === steps.length - 1;
	const next = () => (last ? closeDialog(WELCOME_DIALOG) : setAt(at + 1));

	return (
		<>
			<Dialog
				id={WELCOME_DIALOG}
				width="md"
				title={t("welcome.title", { name: BRAND.name })}
				description={t("welcome.step", {
					step: at + 1,
					total: steps.length,
				})}
				onClose={() => {
					setWelcomed().catch((err) =>
						console.warn("Keeping the first start failed:", err),
					);
				}}
			>
				<div className={settingsCard}>
					{step === "language" && (
						<SettingRow
							label={t("settings.global.language.label")}
							hint={t("welcome.later")}
							htmlFor="welcome-language"
						>
							<Select
								id="welcome-language"
								className="w-48"
								value={language}
								options={[
									{
										value: "sys",
										label: t("settings.global.language.options.sys"),
									},
									...AVAILABLE_LANGUAGES.map((code) => ({
										value: code,
										label: LANGUAGE_NAMES[code] ?? code,
									})),
								]}
								onChange={(chosen) => {
									setLanguage(chosen)
										.then(() => applyLanguage(chosen))
										.catch((err) => showError(err));
								}}
							/>
						</SettingRow>
					)}
					{step === "folder" && (
						<SettingField
							label={t("settings.global.install_path.label")}
							hint={
								space
									? t("welcome.free", {
											free: bytesToSize(space.availableBytes),
											total: bytesToSize(space.totalBytes),
										})
									: t("welcome.later")
							}
						>
							<PathField
								value={storage ?? ""}
								onPick={async () => {
									try {
										const chosen = await open({
											title: t("settings.global.install_path.modal"),
											directory: true,
											recursive: true,
											defaultPath: storage ?? undefined,
										});
										if (typeof chosen === "string") await setStorage(chosen);
									} catch (err) {
										await showError(err);
									}
								}}
							/>
						</SettingField>
					)}
					{step === "registry" && (
						<div className="flex flex-col gap-1 px-3 py-2.5">
							<span className="text-[13px] text-fg">
								{t("welcome.registry.label")}
							</span>
							<span className="text-xs leading-4.5 text-fg-subtle">
								{t("welcome.registry.hint")}
							</span>
						</div>
					)}
				</div>
				<div className="flex flex-row justify-end gap-2">
					{at > 0 && (
						<Button
							size="sm"
							variant="ghost"
							className="mr-auto"
							onClick={() => setAt(at - 1)}
						>
							{t("welcome.back")}
						</Button>
					)}
					{step === "registry" ? (
						<>
							<Button size="sm" onClick={next}>
								{t("welcome.skip")}
							</Button>
							<Button
								size="sm"
								variant="primary"
								onClick={() => {
									closeDialog(WELCOME_DIALOG);
									openDialog(REGISTRY_DIALOG);
								}}
							>
								<RiAddLine />
								{t("welcome.registry.add")}
							</Button>
						</>
					) : (
						<Button size="sm" variant="primary" onClick={next}>
							{last ? t("welcome.done") : t("welcome.next")}
						</Button>
					)}
				</div>
			</Dialog>
			{steps.includes("registry") && <AddRegistryDialog id={REGISTRY_DIALOG} />}
		</>
	);
};

export default WelcomeDialog;
