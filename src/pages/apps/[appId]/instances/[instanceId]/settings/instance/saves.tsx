import {
	RiCheckLine,
	RiCloseLine,
	RiDeleteBinLine,
	RiDownloadCloud2Line,
	RiFolderOpenLine,
	RiHistoryLine,
	RiLockLine,
	RiLockUnlockLine,
	RiPencilLine,
	RiSave3Line,
	RiSearchLine,
} from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useCloud } from "#components/providers/cloud.js";
import { useDownload } from "#components/providers/download.js";
import { useAppSettings } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import { PathField, TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import {
	type CloudBackup,
	fetchCloudBackup,
	listCloudBackups,
} from "#lib/cloud/client.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	backsUpOnChange,
	backsUpOnExit,
	backupSaves,
	backupsDir,
	DEFAULT_KEEP,
	deleteBackup,
	type FoundSaves,
	findSaves,
	guessSaves,
	KEEP_CHOICES,
	labelBackup,
	listBackups,
	restoreBackup,
	type SaveBackup,
	type SavesGuess,
	type SavesRequest,
} from "#lib/instance/saves.js";
import { openPath } from "#lib/system/open.js";
import { isPending } from "#schema/download.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import SaveFiles from "./saveFiles.js";

const REASONS = [
	"manual",
	"update",
	"verify",
	"uninstall",
	"reset",
	"session",
	"restore",
] as const;

interface SavesSectionProps {
	entry: LibraryEntry;
	// What there is to back up; undefined until the player picks a folder for
	// a game whose registry names none
	request: SavesRequest | undefined;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
}

/**
 * The game's saves: where they are, when they are backed up, and the backups
 * to go back to. Its settings are the game's, for every version of it.
 */
const SavesSection = ({
	entry,
	request,
	gameRunning,
	folderPending,
}: SavesSectionProps) => {
	const t = useTranslations();
	const language = useLocale();
	const { showError } = useErrors();
	const { settings, update } = useAppSettings(entry.appId);
	const { downloadState, isHeld } = useDownload();
	const [found, setFound] = useState<FoundSaves>();
	const { savesOn } = useCloud();
	const [backups, setBackups] = useState<SaveBackup[]>([]);
	// Those only the cloud has
	const [remote, setRemote] = useState<CloudBackup[]>([]);
	const [busy, setBusy] = useState(false);
	// The folders found for a game without one; undefined until looked for
	const [guesses, setGuesses] = useState<SavesGuess[]>();
	const [note, setNote] = useState<string>();
	// What a second click confirms
	const [asked, setAsked] = useState<{
		what: "restore" | "delete";
		file: string;
	}>();
	// The backup being named, and what is typed
	const [naming, setNaming] = useState<{ file: string; name: string }>();

	const { appId } = entry;
	const requestKey = JSON.stringify(request);
	const refresh = useCallback(async () => {
		const wanted: SavesRequest | undefined =
			requestKey && JSON.parse(requestKey);
		const [now, list] = await Promise.all([
			wanted &&
				findSaves(wanted).catch((err) => {
					console.warn("Looking for the saves failed:", err);
					return undefined;
				}),
			listBackups(appId).catch(() => []),
		]);
		setFound(now);
		setBackups(list);
	}, [requestKey, appId]);
	// Again once a game ends: it may have saved
	// biome-ignore lint/correctness/useExhaustiveDependencies: see above
	useEffect(() => {
		refresh();
	}, [refresh, gameRunning]);

	// Apart from those here, which don't wait for a server
	// biome-ignore lint/correctness/useExhaustiveDependencies: again when those here change
	useEffect(() => {
		let live = true;
		if (!savesOn) setRemote([]);
		else
			listCloudBackups(appId)
				.then((list) => live && setRemote(list))
				.catch((err) =>
					console.warn("Listing the cloud's backups failed:", err),
				);
		return () => {
			live = false;
		};
	}, [savesOn, appId, backups]);

	const own = !!request?.folder || !request;
	const writing =
		isHeld(entry.installPath) ||
		downloadState.some(
			(item) => item.installDir === entry.installPath && isPending(item),
		);
	const blocked = busy || gameRunning || folderPending;

	const save = (patch: Partial<AppSettings>) => {
		update(patch).catch((err) =>
			showError(err, { defaultKey: "errors.library.save_failed" }),
		);
	};
	const act = async (work: () => Promise<string | undefined>) => {
		setBusy(true);
		setAsked(undefined);
		setNote(undefined);
		try {
			setNote(await work());
		} catch (err) {
			await showError(err);
		} finally {
			await refresh();
			setBusy(false);
		}
	};

	const pickFolder = async () => {
		const chosen = await open({
			directory: true,
			defaultPath: settings.savesFolder,
		});
		if (typeof chosen !== "string") return;
		await tryFolder(chosen).catch((err) => showError(err));
	};
	// A folder that can't be backed up is not kept
	const tryFolder = async (folder: string) => {
		await findSaves({
			appId,
			instanceId: entry.instanceId,
			installDir: entry.installPath,
			variant: entry.os ?? "windows",
			executable: "",
			saves: [],
			folder,
		});
		// What was chosen in another folder says nothing of this one
		save(
			folder === settings.savesFolder
				? { savesFolder: folder }
				: { savesFolder: folder, savesFiles: undefined },
		);
		setGuesses(undefined);
	};
	const lookForFolder = () =>
		act(async () => {
			const program = entry.executable?.split(/[\\/]/).pop();
			setGuesses(
				await guessSaves(entry, [
					entry.appName,
					...(program ? [program.replace(/\.[^.]+$/, "")] : []),
				]),
			);
			return undefined;
		});

	const momentOf = (at: number) =>
		new Date(at).toLocaleString(language, {
			dateStyle: "medium",
			timeStyle: "short",
		});
	const dateOf = (backup: SaveBackup) => momentOf(backup.created);
	const reasonOf = (backup: { reason: string }) => {
		const known = REASONS.find((reason) => reason === backup.reason);
		return known && t(`saves.reason.${known}`);
	};
	// With one account there is nothing to tell apart
	const showAccounts = backups.some((backup) => backup.otherAccount);
	const total = backups.reduce((sum, backup) => sum + backup.size, 0);

	return (
		<SettingsSection
			title={t("saves.title")}
			footer={
				gameRunning
					? t("saves.running")
					: backups.length
						? t("saves.total", {
								count: backups.length,
								size: bytesToSize(total),
							})
						: undefined
			}
		>
			{own ? (
				<SettingField
					label={t("saves.folder.label")}
					hint={t("saves.folder.hint")}
					htmlFor="saves-folder"
				>
					<div className="flex flex-row gap-1.5">
						<PathField
							id="saves-folder"
							value={settings.savesFolder ?? ""}
							placeholder={t("saves.folder.placeholder")}
							onPick={pickFolder}
							onOpen={
								settings.savesFolder
									? () =>
											openPath(settings.savesFolder ?? "").catch((err) =>
												showError(err, {
													defaultKey: "errors.launcher.open_folder_failed",
												}),
											)
									: undefined
							}
							openLabel={t("common.open")}
							disabled={busy}
						/>
						{settings.savesFolder && (
							<Button
								variant="ghost"
								size="icon"
								title={t("saves.folder.clear")}
								aria-label={t("saves.folder.clear")}
								onClick={() =>
									save({ savesFolder: undefined, savesFiles: undefined })
								}
							>
								<RiCloseLine />
							</Button>
						)}
						{!settings.savesFolder && (
							<Button disabled={busy} onClick={lookForFolder}>
								<RiSearchLine />
								{t("saves.folder.find")}
							</Button>
						)}
					</div>
					{!settings.savesFolder && guesses && (
						<div role="status" className="flex flex-col gap-1.5 pt-1.5">
							<span className="text-xs leading-4.5 text-fg-subtle">
								{guesses.length
									? t("saves.folder.found")
									: t("saves.folder.not_found")}
							</span>
							{guesses.map((guess) => (
								<div
									key={guess.folder}
									className="flex flex-row items-center justify-between gap-3 rounded-field border border-line px-3 py-2"
								>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="text-[13px] wrap-anywhere text-fg">
											{guess.folder}
										</span>
										<span className="text-xs text-fg-subtle tabular-nums">
											{[
												t("saves.files", { count: guess.files }),
												bytesToSize(guess.bytes),
												momentOf(guess.modified),
											].join(" · ")}
										</span>
									</div>
									<div className="flex shrink-0 flex-row gap-1.5">
										<Button
											size="sm"
											variant="ghost"
											onClick={() =>
												openPath(guess.folder).catch((err) => showError(err))
											}
										>
											{t("common.open")}
										</Button>
										<Button
											size="sm"
											aria-label={t("saves.folder.use", {
												folder: guess.folder,
											})}
											onClick={() =>
												tryFolder(guess.folder).catch((err) => showError(err))
											}
										>
											{t("saves.folder.pick")}
										</Button>
									</div>
								</div>
							))}
						</div>
					)}
				</SettingField>
			) : (
				<SettingRow
					label={t("saves.found.label")}
					hint={
						found?.files ? (
							<span className="wrap-anywhere">{found.folders.join(", ")}</span>
						) : (
							t("saves.found.none")
						)
					}
				>
					{!!found?.files && (
						<>
							<span className="text-xs text-fg-faint tabular-nums">
								{bytesToSize(found.bytes)}
							</span>
							<Button
								size="sm"
								onClick={() =>
									openPath(found.folders[0]).catch((err) =>
										showError(err, {
											defaultKey: "errors.launcher.open_folder_failed",
										}),
									)
								}
							>
								{t("common.open")}
							</Button>
						</>
					)}
				</SettingRow>
			)}
			{request?.folder && (
				<SaveFiles
					key={request.folder}
					request={request}
					files={settings.savesFiles}
					found={found}
					disabled={busy}
					onChange={(files) => save({ savesFiles: files })}
				/>
			)}
			{request && (
				<>
					<SettingRow
						label={t("saves.on_change.label")}
						hint={t("saves.on_change.hint")}
						htmlFor="saves-on-change"
					>
						<Switch
							id="saves-on-change"
							checked={backsUpOnChange(settings)}
							onCheckedChange={(on) => save({ backupOnChange: on })}
						/>
					</SettingRow>
					<SettingRow
						label={t("saves.on_exit.label")}
						hint={t("saves.on_exit.hint")}
						htmlFor="saves-on-exit"
					>
						<Switch
							id="saves-on-exit"
							checked={backsUpOnExit(settings, savesOn)}
							onCheckedChange={(on) => save({ backupOnExit: on })}
						/>
					</SettingRow>
					<SettingRow
						label={t("saves.keep.label")}
						hint={t("saves.keep.hint")}
						htmlFor="saves-keep"
					>
						<Select
							id="saves-keep"
							className="w-24"
							value={String(settings.backupKeep ?? DEFAULT_KEEP)}
							options={KEEP_CHOICES.map((count) => ({
								value: String(count),
								label: String(count),
							}))}
							onChange={(count) => save({ backupKeep: Number(count) })}
						/>
					</SettingRow>
				</>
			)}
			<div className="flex flex-row flex-wrap items-center gap-1.5 px-3 py-2">
				<Button
					size="sm"
					disabled={!request || blocked}
					onClick={() =>
						act(async () => {
							if (!request) return undefined;
							const made = await backupSaves(request, "manual", settings);
							return !made
								? t("saves.found.none")
								: made.unchanged
									? t("saves.unchanged")
									: t("saves.made");
						})
					}
				>
					<RiSave3Line />
					{t("saves.back_up")}
				</Button>
				{backups.length > 0 && (
					<Button
						variant="ghost"
						size="sm"
						onClick={() =>
							backupsDir(appId)
								.then((dir) => openPath(dir))
								.catch((err) => showError(err))
						}
					>
						<RiFolderOpenLine />
						{t("saves.open_backups")}
					</Button>
				)}
				{note && (
					<span role="status" className="px-1 text-[13px] text-fg-muted">
						{note}
					</span>
				)}
			</div>
			{backups.length > 0 && (
				<ul
					aria-label={t("saves.backups")}
					className="flex max-h-72 flex-col divide-y divide-line-soft overflow-y-auto"
				>
					{backups.map((backup) => {
						const date = dateOf(backup);
						const confirming = asked?.file === backup.file && asked.what;
						const title = backup.name || date;
						if (naming?.file === backup.file)
							return (
								<li key={backup.file} className="px-3 py-2">
									<form
										className="flex flex-row items-center gap-1.5"
										onSubmit={(event) => {
											event.preventDefault();
											act(async () => {
												await labelBackup(appId, {
													...backup,
													name: naming.name.trim(),
												});
												setNaming(undefined);
												return undefined;
											});
										}}
									>
										<TextInput
											autoFocus
											className="min-w-0 grow"
											maxLength={80}
											value={naming.name}
											placeholder={date}
											aria-label={t("saves.name_of", { date })}
											onChange={(event) =>
												setNaming({
													file: backup.file,
													name: event.target.value,
												})
											}
											onKeyDown={(event) => {
												if (event.key === "Escape") setNaming(undefined);
											}}
										/>
										<Button type="submit" size="sm" disabled={busy}>
											<RiCheckLine />
											{t("common.done")}
										</Button>
										<Button
											size="sm"
											variant="ghost"
											onClick={() => setNaming(undefined)}
										>
											{t("common.cancel")}
										</Button>
									</form>
								</li>
							);
						return (
							<li
								key={backup.file}
								className="flex flex-row flex-wrap items-center justify-between gap-x-6 gap-y-1.5 px-3 py-2"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<span className="text-[13px] wrap-anywhere text-fg tabular-nums">
										{title}
									</span>
									<span className="text-xs text-fg-subtle tabular-nums">
										{[
											backup.name && date,
											reasonOf(backup),
											backup.computer &&
												t("saves.computer", { name: backup.computer }),
											showAccounts &&
												backup.account &&
												t("saves.account", { name: backup.account }),
											backup.instanceId !== entry.instanceId &&
												t("version.label", { version: backup.instanceId }),
											t("saves.files", { count: backup.files }),
											bytesToSize(backup.size),
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
								{confirming ? (
									<div className="flex flex-row flex-wrap items-center gap-1.5">
										<span className="px-1 text-[13px] text-fg-muted">
											{confirming === "restore"
												? backup.otherAccount && backup.account
													? t("saves.restore_other", {
															name: backup.account,
														})
													: t("saves.restore_confirm")
												: t("saves.delete_confirm")}
										</span>
										<Button
											size="sm"
											variant={confirming === "restore" ? "primary" : "danger"}
											disabled={
												blocked || (confirming === "restore" && writing)
											}
											onClick={() =>
												act(async () => {
													if (confirming === "delete") {
														await deleteBackup(appId, backup.file);
														return undefined;
													}
													if (!request) return undefined;
													await restoreBackup(request, backup.file, settings);
													return t("saves.restored");
												})
											}
										>
											<RiCheckLine />
											{t("common.confirm")}
										</Button>
										<Button
											size="sm"
											variant="ghost"
											onClick={() => setAsked(undefined)}
										>
											{t("common.cancel")}
										</Button>
									</div>
								) : (
									<div className="flex flex-row items-center gap-1.5">
										<Button
											size="sm"
											disabled={!request || blocked || writing}
											aria-label={t("saves.restore_from", { date })}
											onClick={() =>
												setAsked({ what: "restore", file: backup.file })
											}
										>
											<RiHistoryLine />
											{t("saves.restore")}
										</Button>
										<Button
											size="icon"
											variant="ghost"
											className="size-8!"
											disabled={busy}
											aria-pressed={backup.locked}
											title={
												backup.locked ? t("saves.unlock") : t("saves.lock")
											}
											aria-label={t("saves.lock_from", { date })}
											onClick={() =>
												act(async () => {
													await labelBackup(appId, {
														...backup,
														locked: !backup.locked,
													});
													return undefined;
												})
											}
										>
											{backup.locked ? (
												<RiLockLine className="text-highlight" />
											) : (
												<RiLockUnlockLine />
											)}
										</Button>
										<Button
											size="icon"
											variant="ghost"
											className="size-8!"
											disabled={busy}
											title={t("saves.name")}
											aria-label={t("saves.name_of", { date })}
											onClick={() =>
												setNaming({ file: backup.file, name: backup.name })
											}
										>
											<RiPencilLine />
										</Button>
										<Button
											size="icon"
											variant="ghost"
											className="size-8!"
											disabled={busy}
											title={t("saves.delete")}
											aria-label={t("saves.delete_from", { date })}
											onClick={() =>
												setAsked({ what: "delete", file: backup.file })
											}
										>
											<RiDeleteBinLine />
										</Button>
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{remote.length > 0 && (
				<div className="flex flex-col gap-1 px-3 py-2">
					<span className="text-xs text-fg-subtle">
						{t("cloud.saves.only_there")}
					</span>
					<ul
						aria-label={t("cloud.saves.only_there")}
						className="flex max-h-48 flex-col overflow-y-auto"
					>
						{remote.map((backup) => {
							const date = momentOf(backup.created);
							return (
								<li
									key={backup.id}
									className="flex flex-row flex-wrap items-center justify-between gap-x-6 gap-y-1.5 py-1"
								>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="text-[13px] wrap-anywhere text-fg tabular-nums">
											{backup.name || date}
										</span>
										<span className="text-xs text-fg-subtle tabular-nums">
											{[
												backup.name && date,
												reasonOf(backup),
												t("saves.computer", { name: backup.computer }),
												backup.instanceId !== entry.instanceId &&
													t("version.label", { version: backup.instanceId }),
												bytesToSize(backup.size),
											]
												.filter(Boolean)
												.join(" · ")}
										</span>
									</div>
									<Button
										size="sm"
										disabled={busy}
										aria-label={t("cloud.saves.download_from", { date })}
										onClick={() =>
											act(async () => {
												await fetchCloudBackup(appId, backup.id);
												return undefined;
											})
										}
									>
										<RiDownloadCloud2Line />
										{t("cloud.saves.download")}
									</Button>
								</li>
							);
						})}
					</ul>
				</div>
			)}
		</SettingsSection>
	);
};

export default SavesSection;
