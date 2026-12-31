import {
	RiDownload2Line,
	RiRestartLine,
	RiUpload2Line,
} from "@remixicon/react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { relaunch } from "@tauri-apps/plugin-process";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import {
	isBuiltinRegistry,
	useRegistry,
} from "#components/providers/registry.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { readPicture, writePicture } from "#lib/data/library.js";
import { fetchRegistry } from "#lib/data/registry.js";
import {
	importedGame,
	importedShelf,
	localGame,
	readLauncherData,
	writeLauncherData,
} from "#lib/data/transfer.js";
import { withUsedMods } from "#lib/data/usedMods.js";
import { findApp } from "#lib/library/renamed.js";
import { readTransferred, saveTransferred } from "#lib/settings/preferences.js";
import { updateShelf, useShelfState } from "#lib/settings/shelf.js";
import type { LauncherData, Picture } from "#schema/launcherData.js";

const IMPORT_DIALOG = "import-data-dialog";
const FILTERS = [{ name: "JSON", extensions: ["json"] }];

/** Saves the player's data to a file, and adds what is in such a file. */
const DataSection = () => {
	const t = useTranslations();
	const format = useFormatter();
	const { showError } = useErrors();
	const { registries, apps, add } = useRegistry();
	const { entries, appSettings, getAppSettings, updateAppSettings, loading } =
		useLibrary();
	const shelf = useShelfState();
	const [picked, setPicked] = useState<LauncherData>();
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string>();
	const [restart, setRestart] = useState(false);

	const exportData = async () => {
		const path = await save({
			filters: FILTERS,
			defaultPath: `${BRAND.name}.json`,
		});
		if (!path) return;
		const pictures: Record<string, { cover?: Picture; background?: Picture }> =
			{};
		for (const [id, { customCover, customBackground }] of Object.entries(
			appSettings,
		))
			if (customCover || customBackground)
				pictures[id] = {
					cover: customCover ? await readPicture(id, customCover) : undefined,
					background: customBackground
						? await readPicture(id, customBackground)
						: undefined,
				};
		await writeTextFile(
			path,
			writeLauncherData({
				settings: await readTransferred(),
				registries: registries.filter(
					(registry) => !isBuiltinRegistry(registry),
				),
				shelf,
				games: await withUsedMods(appSettings, entries, apps, (entry) =>
					t("settings.launcher.data.mods", {
						version: entry.instanceName ?? entry.instanceId,
						date: format.dateTime(new Date(), { dateStyle: "medium" }),
					}),
				),
				pictures,
			}),
		);
		setNote(t("settings.launcher.data.exported"));
	};
	const pickFile = async () => {
		const path = await open({ filters: FILTERS });
		if (typeof path !== "string") return;
		setPicked(readLauncherData(await readTextFile(path)));
		openDialog(IMPORT_DIALOG);
	};

	// Those not here yet. Without BRAND.customRegistries none can be added.
	const newRegistries = BRAND.customRegistries
		? (picked?.registries ?? []).filter(
				({ url }) => !registries.some((registry) => registry.url === url),
			)
		: [];

	const importData = async (data: LauncherData) => {
		for (const [id, transferred] of Object.entries(data.games)) {
			const app = findApp(apps, id);
			const appId = app?.id ?? id;
			const game = localGame(app, transferred);
			const own = getAppSettings(appId);
			const { cover, background } = game;
			await updateAppSettings(appId, {
				...importedGame(own, game),
				...(cover &&
					!own.customCover && {
						customCover: await writePicture(appId, "cover", cover),
					}),
				...(background &&
					!own.customBackground && {
						customBackground: await writePicture(
							appId,
							"background",
							background,
						),
					}),
			});
		}
		await updateShelf((own) => importedShelf(own, data.shelf));
		await saveTransferred(data.settings);
		setRestart(Object.keys(data.settings).length > 0);
		const known = new Set(registries.map(({ id }) => id));
		const left: string[] = [];
		for (const { name, url } of newRegistries) {
			const registry = await fetchRegistry(url).catch((err) => {
				console.error(`The registry at ${url} could not be added:`, err);
			});
			// One with the id of a registry here would replace it
			if (!registry || known.has(registry.id)) {
				left.push(name);
				continue;
			}
			known.add(registry.id);
			await add(registry);
		}
		setNote(
			left.length
				? t("settings.launcher.data.imported_without", {
						names: left.join(", "),
					})
				: t("settings.launcher.data.imported"),
		);
	};

	const run = (work: () => Promise<void>) => async () => {
		setBusy(true);
		setNote(undefined);
		try {
			await work();
		} catch (err) {
			await showError(err, { defaultKey: "errors.data.failed" });
		} finally {
			setBusy(false);
		}
	};

	const counts = picked && [
		t("settings.launcher.data.games", {
			count: Object.keys(picked.games).length,
		}),
		t("settings.launcher.data.collections", {
			count: picked.shelf.collections.length,
		}),
		t("settings.launcher.data.settings", {
			count: Object.keys(picked.settings).length,
		}),
	];

	return (
		<SettingsSection
			title={t("settings.sections.data")}
			footer={note && <span role="status">{note}</span>}
		>
			<SettingRow
				label={t("settings.launcher.data.label")}
				hint={t("settings.launcher.data.hint")}
			>
				{restart && (
					<Button size="sm" variant="primary" onClick={run(relaunch)}>
						<RiRestartLine />
						{t("settings.launcher.data.restart")}
					</Button>
				)}
				<Button size="sm" disabled={busy || loading} onClick={run(exportData)}>
					<RiUpload2Line />
					{t("settings.launcher.data.export")}
				</Button>
				<Button size="sm" disabled={busy || loading} onClick={run(pickFile)}>
					<RiDownload2Line />
					{t("settings.launcher.data.import")}
				</Button>
			</SettingRow>
			<Dialog
				id={IMPORT_DIALOG}
				width="md"
				title={t("settings.launcher.data.confirm.title")}
				description={t("settings.launcher.data.confirm.description")}
				dismissible={!busy}
			>
				<ul className="flex list-disc flex-col gap-1 ps-5 text-[13px] text-fg-muted">
					{counts?.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
				{newRegistries.length > 0 && (
					<div className="flex flex-col gap-1.5 text-[13px] text-fg-muted">
						<p>{t("settings.launcher.data.confirm.registries")}</p>
						<ul className="flex max-h-48 flex-col gap-1 overflow-y-auto font-mono text-xs text-fg wrap-anywhere">
							{newRegistries.map(({ url }) => (
								<li key={url}>{url}</li>
							))}
						</ul>
					</div>
				)}
				<div className="flex flex-row justify-end gap-2">
					<Button
						variant="ghost"
						disabled={busy}
						onClick={() => closeDialog(IMPORT_DIALOG)}
					>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						disabled={busy}
						onClick={run(async () => {
							try {
								if (picked) await importData(picked);
							} finally {
								closeDialog(IMPORT_DIALOG);
							}
						})}
					>
						{t("settings.launcher.data.import")}
					</Button>
				</div>
			</Dialog>
		</SettingsSection>
	);
};

export default DataSection;
