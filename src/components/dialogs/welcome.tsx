import { RiAddLine, RiCheckLine, RiLoginBoxLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import CloudCodeField from "#components/cloud/codeField.js";
import AddRegistryDialog from "#components/dialogs/addRegistry.js";
import { useCloud } from "#components/providers/cloud.js";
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

/** Offers the brand's own cloud (BRAND_CLOUD_URL). Signing in later is fine. */
const CloudOffer = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { status, connect } = useCloud();
	const [busy, setBusy] = useState(false);

	return (
		<>
			<div className="flex flex-col items-start gap-2.5 px-3 py-2.5">
				<div className="flex flex-col gap-0.5">
					<span className="text-[13px] text-fg">
						{t("welcome.cloud.label")}
					</span>
					<span className="text-xs leading-4.5 text-fg-subtle">
						{t("welcome.cloud.hint")}
					</span>
				</div>
				{status ? (
					<span
						role="status"
						className="flex flex-row items-center gap-1.5 text-[13px] text-fg-muted"
					>
						<RiCheckLine className="size-4 shrink-0 text-highlight" />
						<span className="wrap-anywhere">
							{t("welcome.cloud.signed_in", { username: status.username })}
						</span>
					</span>
				) : (
					<Button
						size="sm"
						disabled={busy}
						onClick={async () => {
							setBusy(true);
							try {
								await connect(BRAND.cloudUrl);
							} catch (err) {
								await showError(err);
							} finally {
								setBusy(false);
							}
						}}
					>
						<RiLoginBoxLine />
						{t("cloud.sign_in.button")}
					</Button>
				)}
			</div>
			{!status && <CloudCodeField />}
		</>
	);
};

/**
 * The launcher's first start: its language, the folder for games, a registry
 * while there are no games yet, and the brand's cloud if it has one, all beside
 * the brand's logo. Each has a default, so closing it is fine. Mounted once, in
 * the app.
 */
const WelcomeDialog = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { apps, loading } = useRegistry();
	const { loading: libraryLoading } = useLibrary();
	const { language, storage, setLanguage, setStorage } = usePreferences();
	// Whether it is known to be the first start
	const [first, setFirst] = useState(false);
	const space = useDiskSpace(first ? (storage ?? undefined) : undefined);

	const ready = !loading && !libraryLoading;
	useEffect(() => {
		if (!ready) return;
		welcomePending()
			.then((pending) => {
				if (pending) setFirst(true);
			})
			.catch((err) => console.warn("Reading the first start failed:", err));
	}, [ready]);
	useEffect(() => {
		if (first) openDialog(WELCOME_DIALOG);
	}, [first]);

	if (!first) return null;
	const title = t("welcome.title", { name: BRAND.name });

	return (
		<>
			<Dialog
				id={WELCOME_DIALOG}
				width="xl"
				label={title}
				// Over the dialog's padding, so the brand's side reaches its edges
				contentClassName="-m-4 grid sm:grid-cols-[2fr_3fr]"
				onClose={() => {
					setWelcomed().catch((err) =>
						console.warn("Keeping the first start failed:", err),
					);
				}}
			>
				<div className="flex flex-col items-center justify-center gap-6 border-line bg-canvas p-6 text-center max-sm:border-b sm:border-r">
					<img
						src={BRAND.logo}
						alt=""
						className="h-20 max-w-full object-contain sm:h-32"
					/>
					<div className="flex max-w-full flex-col gap-2">
						<h2 className="type-heading text-2xl text-balance wrap-anywhere">
							{title}
						</h2>
						<p className="text-[13px] leading-5 text-pretty text-fg-subtle">
							{t("welcome.hint")}
						</p>
					</div>
				</div>
				<div className="flex min-w-0 flex-col gap-4 p-6 sm:pt-12">
					<div className={settingsCard}>
						<SettingRow
							label={t("settings.global.language.label")}
							htmlFor="welcome-language"
						>
							<Select
								id="welcome-language"
								className="w-40"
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
						<SettingField
							label={t("settings.global.install_path.label")}
							hint={
								space
									? t("welcome.free", {
											free: bytesToSize(space.availableBytes),
											total: bytesToSize(space.totalBytes),
										})
									: t("welcome.folder")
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
						{BRAND.customRegistries && !apps.length && (
							<div className="flex flex-col items-start gap-2.5 px-3 py-2.5">
								<div className="flex flex-col gap-0.5">
									<span className="text-[13px] text-fg">
										{t("welcome.registry.label")}
									</span>
									<span className="text-xs leading-4.5 text-fg-subtle">
										{t("welcome.registry.hint")}
									</span>
								</div>
								<Button size="sm" onClick={() => openDialog(REGISTRY_DIALOG)}>
									<RiAddLine />
									{t("welcome.registry.add")}
								</Button>
							</div>
						)}
						{BRAND.cloudUrl && <CloudOffer />}
					</div>
					<Button
						variant="primary"
						className="mt-auto self-end"
						onClick={() => closeDialog(WELCOME_DIALOG)}
					>
						{t("welcome.start")}
					</Button>
				</div>
			</Dialog>
			{BRAND.customRegistries && <AddRegistryDialog id={REGISTRY_DIALOG} />}
		</>
	);
};

export default WelcomeDialog;
