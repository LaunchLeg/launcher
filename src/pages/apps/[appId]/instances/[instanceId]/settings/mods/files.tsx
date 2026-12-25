import {
	RiCheckLine,
	RiCloseLine,
	RiExternalLinkLine,
	RiRestartLine,
} from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { settingsCard, settingsRow } from "#components/ui/settings.js";
import { pageFileName } from "#lib/download/hosts.js";
import type { EditableFile } from "#lib/instance/keep.js";
import type { DownloadConfig } from "#schema/registry.js";

// The file name at the end of a download URL
const urlFileName = (url: string) => {
	try {
		return new URL(url).pathname.split("/").filter(Boolean).pop() ?? url;
	} catch {
		return url;
	}
};

// Where an HTTPS file lands: a path ending in a slash is the folder it goes in
const httpsTarget = (path: string | undefined, url: string) =>
	!path
		? urlFileName(url)
		: /[\\/]$/.test(path)
			? `${path}${urlFileName(url)}`
			: path;

const fileLine =
	"font-mono text-[11px] leading-4 break-all text-fg-subtle" as const;

/** One download of a mod: where its files go, and where they come from. */
const DownloadRow = ({ download }: { download: DownloadConfig }) => {
	const t = useTranslations();
	if (download.source === "https")
		return (
			<>
				{download.extract ? (
					<span className="text-[13px] text-fg">
						{download.path
							? t("settings.mods.files.archive", { path: download.path })
							: t("settings.mods.files.archive_root")}
					</span>
				) : (
					<span className="truncate font-mono text-xs text-fg">
						{httpsTarget(download.path, download.url)}
					</span>
				)}
				<span
					title={download.url}
					className="truncate font-mono text-[11px] text-fg-faint"
				>
					{download.url}
				</span>
			</>
		);
	if (download.source === "page") {
		const name = pageFileName(download) ?? download.url;
		return (
			<>
				{download.extract ? (
					<span className="text-[13px] text-fg">
						{download.path
							? t("settings.mods.files.archive", { path: download.path })
							: t("settings.mods.files.archive_root")}
					</span>
				) : (
					<span className="truncate font-mono text-xs text-fg">
						{!download.path
							? name
							: /[\\/]$/.test(download.path)
								? `${download.path}${name}`
								: download.path}
					</span>
				)}
				<span
					title={download.url}
					className="truncate font-mono text-[11px] text-fg-faint"
				>
					{download.url}
				</span>
			</>
		);
	}
	if (download.source === "release" || download.source === "actions") {
		const isRelease = download.source === "release";
		const name =
			download.resolved?.name ??
			(isRelease ? download.file : download.artifact);
		const repo =
			isRelease && download.host
				? `${download.host.replace(/^https:\/\//, "")}/${download.repo}`
				: download.repo;
		return (
			<>
				{download.extract ? (
					<span className="text-[13px] text-fg">
						{download.path
							? t("settings.mods.files.archive", { path: download.path })
							: t("settings.mods.files.archive_root")}
					</span>
				) : (
					<span className="truncate font-mono text-xs text-fg">
						{!download.path
							? name
							: /[\\/]$/.test(download.path)
								? `${download.path}${name}`
								: download.path}
					</span>
				)}
				<span
					title={download.resolved?.url}
					className="truncate font-mono text-[11px] text-fg-faint"
				>
					{isRelease
						? t("settings.mods.files.release", {
								repo,
								release: download.resolved?.tag ?? download.release ?? "latest",
							})
						: t("settings.mods.files.build", {
								repo,
								build: download.resolved
									? `#${download.resolved.run}`
									: download.branch,
							})}
				</span>
			</>
		);
	}
	if (download.source === "request")
		return (
			<>
				{download.extract ? (
					<span className="text-[13px] text-fg">
						{download.path
							? t("settings.mods.files.archive", { path: download.path })
							: t("settings.mods.files.archive_root")}
					</span>
				) : (
					<span className="truncate font-mono text-xs text-fg">
						{httpsTarget(download.path, download.resolved ?? download.url)}
					</span>
				)}
				<span
					title={download.resolved ?? download.url}
					className="truncate font-mono text-[11px] text-fg-faint"
				>
					{download.url}
				</span>
			</>
		);
	if (download.source === "torrent")
		return (
			<>
				<span className="text-[13px] text-fg">
					{download.path
						? t("settings.mods.files.torrent_into", { path: download.path })
						: t("settings.mods.files.torrent")}
				</span>
				{download.files?.map((file) => (
					<span key={file} className={fileLine}>
						{file}
					</span>
				))}
				<span
					title={download.url}
					className="truncate font-mono text-[11px] text-fg-faint"
				>
					{download.url}
				</span>
			</>
		);
	return (
		<>
			<span className="text-[13px] text-fg">
				{download.path
					? t("settings.mods.files.depot_into", {
							depot: String(download.depotId),
							path: download.path,
						})
					: t("settings.mods.files.depot", {
							depot: String(download.depotId),
						})}
			</span>
			{download.files?.length ? (
				download.files.map((file) => (
					<span key={file} className={fileLine}>
						{file}
					</span>
				))
			) : (
				<span className="text-xs text-fg-faint">
					{t("settings.mods.files.whole_depot")}
				</span>
			)}
		</>
	);
};

interface ModFilesProps {
	downloads: DownloadConfig[];
	// What turning the mod off removes
	remove?: string[];
	// The mod's files in the game folder the player may edit
	editable: EditableFile[];
	onOpen: (path: string) => void;
	// Deletes the kept files and brings the mod's own again; not set when
	// the mod keeps none that are there
	onRestore?: () => void;
	// Whether the mod is on, so its files come again after a restore
	enabled: boolean;
	// Nothing can change (the game runs, changes are being applied)
	disabled: boolean;
}

/**
 * The mod's files the player may edit, each opened in the program set for
 * its type, and a way back to the mod's own copies of the kept ones.
 */
const EditableFiles = ({
	editable,
	onOpen,
	onRestore,
	enabled,
	disabled,
}: Pick<
	ModFilesProps,
	"editable" | "onOpen" | "onRestore" | "enabled" | "disabled"
>) => {
	const t = useTranslations();
	const [confirming, setConfirming] = useState(false);
	if (!editable.length) return null;
	return (
		<div className="flex flex-col gap-1.5">
			<h3 className="type-label px-0.5 text-[13px] text-fg-subtle">
				{t("settings.mods.files.editable.header")}
			</h3>
			<ul className={`${settingsCard} max-h-48 overflow-y-auto`}>
				{editable.map((file) => (
					<li
						key={file.path}
						className={`flex min-w-0 flex-row items-center gap-2 ${settingsRow}`}
					>
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="truncate font-mono text-xs text-fg">
								{file.path}
							</span>
							<span className="text-[11px] text-fg-faint">
								{file.kept
									? t("settings.mods.files.editable.kept")
									: t("settings.mods.files.editable.config")}
							</span>
						</span>
						<Button variant="ghost" size="sm" onClick={() => onOpen(file.path)}>
							<RiExternalLinkLine className="size-4" />
							{t("common.open")}
						</Button>
					</li>
				))}
			</ul>
			{onRestore && (
				<div className="flex flex-row flex-wrap items-center gap-1.5 px-0.5">
					{confirming ? (
						<>
							<span className="px-1 text-[13px] text-danger-fg">
								{enabled
									? t("settings.mods.files.restore.confirm")
									: t("settings.mods.files.restore.confirm_off")}
							</span>
							<Button
								variant="danger"
								size="sm"
								disabled={disabled}
								onClick={() => {
									setConfirming(false);
									onRestore();
								}}
							>
								<RiCheckLine className="size-4" />
								{t("common.confirm")}
							</Button>
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setConfirming(false)}
							>
								<RiCloseLine className="size-4" />
								{t("common.cancel")}
							</Button>
						</>
					) : (
						<Button
							variant="destructive"
							size="sm"
							disabled={disabled}
							title={t("settings.mods.files.restore.hint")}
							onClick={() => setConfirming(true)}
						>
							<RiRestartLine className="size-4" />
							{t("settings.mods.files.restore.button")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
};

/** What a mod downloads, the files the player edits, and what turning it off removes. */
const ModFiles = ({
	downloads,
	remove,
	editable,
	onOpen,
	onRestore,
	enabled,
	disabled,
}: ModFilesProps) => {
	const t = useTranslations();
	const removed = (remove ?? []).filter((line) => line.trim());
	return (
		<>
			<EditableFiles
				editable={editable}
				onOpen={onOpen}
				onRestore={onRestore}
				enabled={enabled}
				disabled={disabled}
			/>
			<div className="flex flex-col gap-1.5">
				<h3 className="type-label px-0.5 text-[13px] text-fg-subtle">
					{t("settings.mods.files.header")}
				</h3>
				{downloads.length ? (
					<ul className={`${settingsCard} max-h-48 overflow-y-auto`}>
						{downloads.map((download, index) => (
							<li
								// Downloads have no id; their order is fixed by the registry
								// biome-ignore lint/suspicious/noArrayIndexKey: see above
								key={index}
								className={`flex min-w-0 flex-col gap-0.5 ${settingsRow}`}
							>
								<DownloadRow download={download} />
							</li>
						))}
					</ul>
				) : (
					<span className="px-0.5 text-xs text-fg-faint">
						{t("settings.mods.files.none")}
					</span>
				)}
			</div>
			<div className="flex flex-col gap-1.5">
				<h3 className="type-label px-0.5 text-[13px] text-fg-subtle">
					{t("settings.mods.remove.header")}
				</h3>
				{removed.length ? (
					<ul className={`${settingsCard} max-h-40 overflow-y-auto py-1`}>
						{removed.map((line) => (
							<li
								key={line}
								className="px-3 py-1 font-mono text-[11px] leading-4 break-all text-fg-muted"
							>
								{line}
							</li>
						))}
					</ul>
				) : (
					<span className="px-0.5 text-xs leading-4.5 text-fg-faint">
						{t("settings.mods.remove.none")}
					</span>
				)}
			</div>
		</>
	);
};

export default ModFiles;
