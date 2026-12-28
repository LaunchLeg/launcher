import {
	RiAddLine,
	RiDeleteBinLine,
	RiErrorWarningLine,
	RiExternalLinkLine,
	RiLoopRightLine,
	RiUser3Line,
} from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { PathField, TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import { SettingRow, settingsCard } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	deleteLocalMod,
	fetchLocalMod,
	keepLocalMod,
	type LocalModKey,
	newLocalMod,
	withLocalMod,
	withoutLocalMod,
} from "#lib/mods/local.js";
import {
	originPage,
	type SiteRelease,
	siteName,
} from "#lib/mods/sites/index.js";
import ModBrowser from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/browser.js";
import { useSiteMods } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/sites.js";
import type { LocalMod } from "#schema/library.js";
import type { ModSource } from "#schema/registry.js";

const ADD_DIALOG = "add-local-mod-dialog";
const DELETE_DIALOG = "delete-local-mod-dialog";

type Kind = LocalMod["source"]["kind"];

// The extensions of the archives the launcher unpacks
const ARCHIVE_EXTENSIONS = ["zip", "7z", "rar"];
const ARCHIVE = /\.(zip|7z|rar)$/i;

// The name a picked file or folder suggests
const baseName = (path: string) =>
	(path.split(/[\\/]/).filter(Boolean).pop() ?? "").replace(ARCHIVE, "");

interface LocalModsProps {
	// Whether their list is shown; adding one works without it
	listed: boolean;
	modKey: LocalModKey;
	installPath: string;
	// The sites the registry has mods from
	sources: ModSource[];
	// Tells the user when the game runs, which has its files locked
	blocked: () => Promise<boolean>;
	// Takes a mod's files out of the game folder
	takeOut: (mod: LocalMod) => Promise<void>;
	// One was removed for good
	onRemoved: () => void;
	// The newer versions on those sites, by mod
	updates: ReadonlyMap<string, SiteRelease>;
	// Whether one is being added, updated or removed
	busy: boolean;
	onBusy: (busy: boolean) => void;
	// The sites' mods are open to pick from
	browsing: boolean;
	onBrowsed: () => void;
	// The ones to list, and all there are
	mods: LocalMod[];
	all: LocalMod[];
	// Whether each one is wanted, draft included
	wanted: (mod: LocalMod) => boolean;
	pending: (mod: LocalMod) => boolean;
	onToggle: (mod: LocalMod, on: boolean) => void;
	disabled: boolean;
	// Opens the form for a new one, with an archive dropped on the page
	adding: { archive?: string } | undefined;
	onAdding: () => void;
}

/**
 * The mods the user added to this instance: a switch each, applied with the
 * rest of the screen, and adding or removing one, which happens right away.
 */
const LocalMods = ({
	listed,
	modKey,
	installPath,
	sources,
	blocked,
	takeOut,
	onRemoved,
	updates,
	busy,
	onBusy: setBusy,
	browsing,
	onBrowsed,
	mods,
	all,
	wanted,
	pending,
	onToggle,
	disabled,
	adding,
	onAdding,
}: LocalModsProps) => {
	const t = useTranslations();
	const { updateEntry } = useLibrary();
	const { enqueue } = useDownload();
	const { showError } = useErrors();
	const [deleting, setDeleting] = useState<LocalMod | undefined>();

	const sites = useSiteMods({
		modKey,
		installPath,
		turnOn: (mod) => onToggle(mod, true),
		takeOut,
		blocked,
	});
	const updatable = mods.filter((mod) => updates.has(mod.id));

	const addFromSite = async (source: ModSource, release: SiteRelease) => {
		const { done } = await sites.add(source, release);
		done.catch((err) => showError(err));
	};

	// One after another: each changes the game's folder
	const update = async (outdated: LocalMod[]) => {
		setBusy(true);
		try {
			for (const mod of outdated) {
				const source = sources.find(({ type }) => type === mod.origin?.site);
				const release = updates.get(mod.id);
				if (source && release) await sites.update(mod, source, release);
			}
		} catch (err) {
			await showError(err);
		} finally {
			// What others have too is theirs again
			onRemoved();
			setBusy(false);
		}
	};

	// The form
	const [name, setName] = useState("");
	const [kind, setKind] = useState<Kind>("zip");
	const [path, setPath] = useState("");
	const [url, setUrl] = useState("");
	const [target, setTarget] = useState("");
	const [stripRoot, setStripRoot] = useState(false);
	const [unpack, setUnpack] = useState(false);
	const archive = kind === "zip" || (kind === "url" && unpack);
	const ready =
		!!name.trim() && (kind === "url" ? /^https:\/\//i.test(url) : !!path);

	const record = (mod: LocalMod) =>
		updateEntry(modKey.appId, modKey.instanceId, (current) =>
			withLocalMod(current, mod),
		);

	const openAdd = () => {
		setName("");
		setPath("");
		setUrl("");
		setTarget("");
		setStripRoot(false);
		setUnpack(false);
		openDialog(ADD_DIALOG);
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: once each time it is asked for
	useEffect(() => {
		if (!adding) return;
		openAdd();
		if (adding.archive) {
			setKind("zip");
			setPath(adding.archive);
			setName(baseName(adding.archive));
		}
		onAdding();
	}, [adding]);

	const pick = async () => {
		const picked = await open({
			directory: kind === "folder",
			filters:
				kind === "zip"
					? [
							{
								name: t("settings.mods.local.kind.zip"),
								extensions: ARCHIVE_EXTENSIONS,
							},
						]
					: undefined,
		});
		if (typeof picked !== "string") return;
		setPath(picked);
		if (!name.trim()) setName(baseName(picked));
	};

	const add = async () => {
		const mod = newLocalMod(
			name,
			kind === "url" ? { kind, url } : { kind, path },
			target,
		);
		setBusy(true);
		try {
			if (kind === "url") {
				// Downloaded into the launcher's own folder for it, then listed
				closeDialog(ADD_DIALOG);
				await record(mod);
				await fetchLocalMod(
					modKey,
					mod,
					unpack ? { stripRoot } : undefined,
					enqueue,
				);
			} else {
				await keepLocalMod(modKey, mod, path, kind, stripRoot);
				closeDialog(ADD_DIALOG);
				await record(mod);
			}
		} catch (err) {
			await showError(err);
		} finally {
			setBusy(false);
		}
	};

	// Takes its files out of the game and forgets it
	const remove = async (mod: LocalMod) => {
		setBusy(true);
		try {
			await takeOut(mod);
			await deleteLocalMod(modKey, mod);
			await updateEntry(modKey.appId, modKey.instanceId, (current) =>
				withoutLocalMod(current, mod.id),
			);
			closeDialog(DELETE_DIALOG);
			onRemoved();
		} catch (err) {
			// Files that could not go are still listed, so removing it again
			// retries them
			await showError(err);
		} finally {
			setBusy(false);
		}
	};

	const kinds: { value: Kind; label: string }[] = [
		{ value: "zip", label: t("settings.mods.local.kind.zip") },
		{ value: "folder", label: t("settings.mods.local.kind.folder") },
		{ value: "file", label: t("settings.mods.local.kind.file") },
		{ value: "url", label: t("settings.mods.local.kind.url") },
	];
	const sourceText = (mod: LocalMod) =>
		(mod.origin &&
			`${siteName(mod.origin.site)} · ${mod.origin.label ?? mod.origin.version}`) ??
		mod.source.url ??
		mod.source.path ??
		t(`settings.mods.local.kind.${mod.source.kind}`);

	return (
		<>
			{listed && (
				<section className="flex flex-col gap-1.5">
					<div className="flex min-h-7 flex-row items-end justify-between gap-4 px-0.5 pb-0.5">
						<h2 className="type-label text-[13px] text-fg-subtle">
							{t("settings.mods.local.header")}
						</h2>
						{updatable.length > 1 && (
							<Button
								variant="ghost"
								size="sm"
								disabled={disabled || busy}
								onClick={() => update(updatable)}
							>
								<RiLoopRightLine />
								{t("settings.mods.sites.update_all", {
									count: updatable.length,
								})}
							</Button>
						)}
					</div>
					{mods.length ? (
						<div className={settingsCard}>
							{mods.map((mod) => (
								<div
									key={mod.id}
									className="flex flex-row items-center gap-3 px-3 py-2"
								>
									<RiUser3Line className="size-4 shrink-0 text-fg-faint" />
									<div className="flex min-w-0 flex-1 flex-col gap-0.5">
										<span className="truncate text-[13px] leading-5 text-fg">
											{mod.name}
											{pending(mod) && (
												<span className="ml-2 text-xs text-highlight">
													{wanted(mod)
														? t("settings.mods.pending_on")
														: t("settings.mods.pending_off")}
												</span>
											)}
										</span>
										<span
											title={sourceText(mod)}
											className="truncate font-mono text-[11px] text-fg-faint"
										>
											{mod.target ? `${mod.target}/ ← ` : ""}
											{sourceText(mod)}
										</span>
									</div>
									{updates.has(mod.id) && (
										<Button
											variant="secondary"
											size="sm"
											disabled={disabled || busy}
											aria-label={t("settings.mods.sites.update_label", {
												name: mod.name,
												version: updates.get(mod.id)?.label ?? "",
											})}
											onClick={() => update([mod])}
										>
											<RiLoopRightLine />
											{t("settings.mods.sites.update")}
										</Button>
									)}
									{mod.origin && originPage(mod, sources) && (
										<Button
											variant="ghost"
											size="icon"
											aria-label={t("settings.mods.sites.open_page", {
												name: mod.name,
												site: siteName(mod.origin.site),
											})}
											onClick={() => openUrl(originPage(mod, sources) ?? "")}
										>
											<RiExternalLinkLine />
										</Button>
									)}
									<Button
										variant="ghost"
										size="icon"
										disabled={disabled || busy}
										aria-label={t("settings.mods.local.remove", {
											name: mod.name,
										})}
										onClick={() => {
											setDeleting(mod);
											openDialog(DELETE_DIALOG);
										}}
									>
										<RiDeleteBinLine />
									</Button>
									<Switch
										aria-label={t("settings.mods.toggle", { name: mod.name })}
										checked={wanted(mod)}
										disabled={disabled || busy}
										onCheckedChange={(on) => onToggle(mod, on)}
									/>
								</div>
							))}
						</div>
					) : (
						<span className="px-0.5 text-xs leading-4.5 text-fg-faint">
							{all.length
								? t("settings.mods.no_filter_match")
								: t("settings.mods.local.none")}
						</span>
					)}
				</section>
			)}

			{sources.length > 0 && (
				<ModBrowser
					sources={sources}
					open={browsing}
					onClose={onBrowsed}
					mods={all}
					onAdd={addFromSite}
					disabled={disabled || busy}
				/>
			)}

			<Dialog
				id={ADD_DIALOG}
				width="md"
				title={t("settings.mods.local.add_title")}
				description={t("settings.mods.local.add_description")}
			>
				<div className={settingsCard}>
					<SettingRow
						label={t("settings.mods.local.kind.label")}
						hint={t("settings.mods.local.kind.hint")}
					>
						<Select
							className="w-44"
							value={kind}
							options={kinds}
							onChange={(next) => {
								setKind(next);
								setPath("");
							}}
						/>
					</SettingRow>
					<div className="flex flex-col gap-1.5 px-3 py-2">
						<span className="text-[13px] text-fg">
							{kind === "url"
								? t("settings.mods.local.url")
								: t("settings.mods.local.source")}
						</span>
						{kind === "url" ? (
							<TextInput
								mono
								placeholder="https://"
								value={url}
								onChange={(e) => {
									setUrl(e.target.value);
									// An archive is unpacked unless the user says otherwise
									setUnpack(/\.(zip|7z|rar)([?#]|$)/i.test(e.target.value));
								}}
							/>
						) : (
							<PathField value={path} onPick={pick} />
						)}
						<span className="text-xs leading-4.5 text-fg-subtle">
							{kind === "url"
								? t("settings.mods.local.url_hint")
								: t("settings.mods.local.source_hint")}
						</span>
					</div>
					<div className="flex flex-col gap-1.5 px-3 py-2">
						<label htmlFor="local-mod-name" className="text-[13px] text-fg">
							{t("settings.mods.local.name")}
						</label>
						<TextInput
							id="local-mod-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
						<span className="text-xs leading-4.5 text-fg-subtle">
							{t("settings.mods.local.name_hint")}
						</span>
					</div>
					<div className="flex flex-col gap-1.5 px-3 py-2">
						<label htmlFor="local-mod-target" className="text-[13px] text-fg">
							{t("settings.mods.local.target")}
						</label>
						<TextInput
							id="local-mod-target"
							mono
							placeholder={t("settings.mods.local.target_placeholder")}
							value={target}
							onChange={(e) => setTarget(e.target.value)}
						/>
						<span className="text-xs leading-4.5 text-fg-subtle">
							{t("settings.mods.local.target_hint")}
						</span>
					</div>
					{kind === "url" && (
						<SettingRow
							label={t("settings.mods.local.unpack")}
							hint={t("settings.mods.local.unpack_hint")}
							htmlFor="local-mod-unpack"
						>
							<Switch
								id="local-mod-unpack"
								checked={unpack}
								onCheckedChange={setUnpack}
							/>
						</SettingRow>
					)}
					{archive && (
						<SettingRow
							label={t("settings.mods.local.strip_root")}
							hint={t("settings.mods.local.strip_root_hint")}
							htmlFor="local-mod-strip"
						>
							<Switch
								id="local-mod-strip"
								checked={stripRoot}
								onCheckedChange={setStripRoot}
							/>
						</SettingRow>
					)}
				</div>
				<div className="flex flex-row gap-2.5 rounded-field border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px] leading-5 text-fg">
					<RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning" />
					<span>{t("settings.mods.local.warning")}</span>
				</div>
				<div className="flex flex-row justify-end border-t border-line pt-3">
					<Button variant="primary" disabled={!ready || busy} onClick={add}>
						<RiAddLine />
						{t("settings.mods.local.add")}
					</Button>
				</div>
			</Dialog>

			<Dialog
				id={DELETE_DIALOG}
				width="md"
				title={t("settings.mods.local.remove_title", {
					name: deleting?.name ?? "",
				})}
				description={t("settings.mods.local.remove_description")}
			>
				<div className="flex flex-row justify-end gap-1.5">
					<Button
						variant="ghost"
						disabled={busy}
						onClick={() => closeDialog(DELETE_DIALOG)}
					>
						{t("settings.mods.local.cancel")}
					</Button>
					<Button
						variant="danger"
						disabled={busy || !deleting}
						onClick={() => deleting && remove(deleting)}
					>
						<RiDeleteBinLine />
						{t("settings.mods.local.remove_confirm")}
					</Button>
				</div>
			</Dialog>
		</>
	);
};

export { ARCHIVE };
export default LocalMods;
