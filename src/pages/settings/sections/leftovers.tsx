import { RiDeleteBinLine } from "@remixicon/react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useGamesFolderOf } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	deleteLeftover,
	findLeftovers,
	type Leftover,
	likelyFolders,
} from "#lib/instance/leftovers.js";
import { getStorage } from "#lib/settings/preferences.js";
import type { DownloadItem } from "#schema/download.js";

const DIALOG = "leftovers-dialog";

/**
 * What installs left behind, to pick from; what was picked is listed once more
 * before it is deleted.
 */
const LeftoversSection = ({
	queue,
	onCleaned,
}: {
	queue: DownloadItem[];
	onCleaned: () => void;
}) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { apps } = useRegistry();
	const { entries, loading, getEntry, removeEntry } = useLibrary();
	const gamesFolderOf = useGamesFolderOf();
	const [found, setFound] = useState<Leftover[]>();
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const [deleting, setDeleting] = useState(false);

	// The queue changes with every bit of progress: only its folders count
	const latest = useRef({ entries, queue });
	latest.current = { entries, queue };
	const folders = JSON.stringify(
		queue.map((item) => [item.installDir, item.moveTo, item.status]),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `folders` stands for the queue
	useEffect(() => {
		if (loading) return;
		let live = true;
		getStorage()
			.then((storage) => likelyFolders(apps, storage, gamesFolderOf))
			.then((likely) => findLeftovers(likely, entries, latest.current.queue))
			.then((list) => {
				if (live) setFound(list);
			})
			.catch((err) => console.warn("Looking for leftovers failed:", err));
		return () => {
			live = false;
		};
	}, [apps, entries, loading, gamesFolderOf, folders]);

	const chosen = (found ?? []).filter(({ path }) => picked.has(path));
	const size = bytesToSize(
		chosen.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0),
	);

	const remove = async () => {
		setDeleting(true);
		const gone = new Set<string>();
		try {
			for (const leftover of chosen) {
				await deleteLeftover(
					leftover,
					latest.current.entries,
					latest.current.queue,
					{ getEntry, removeEntry },
				);
				gone.add(leftover.path);
			}
			closeDialog(DIALOG);
		} catch (err) {
			closeDialog(DIALOG);
			await showError(err);
		} finally {
			setFound((list) => list?.filter(({ path }) => !gone.has(path)));
			setPicked(new Set());
			setDeleting(false);
			onCleaned();
		}
	};

	return (
		<SettingsSection
			title={t("settings.storage.leftovers.title")}
			footer={t("settings.storage.leftovers.footer")}
			actions={
				!!found?.length && (
					<Button
						variant="ghost"
						size="sm"
						disabled={!chosen.length || deleting}
						onClick={() => openDialog(DIALOG)}
					>
						<RiDeleteBinLine className="size-4" />
						{t("settings.storage.leftovers.delete")}
					</Button>
				)
			}
		>
			{found?.length ? (
				found.map(({ path, name, bytes, unfinished }) => (
					<label
						key={path}
						className={`${settingsRow} flex cursor-pointer flex-row items-center gap-2.5`}
					>
						<input
							type="checkbox"
							checked={picked.has(path)}
							disabled={deleting}
							onChange={(event) => {
								const next = new Set(picked);
								if (event.target.checked) next.add(path);
								else next.delete(path);
								setPicked(next);
							}}
							className="size-4 shrink-0 cursor-pointer accent-accent-400 disabled:cursor-default"
						/>
						<span className="flex min-w-0 grow flex-col">
							<span className="truncate text-[13px] font-medium text-fg">
								{name}
							</span>
							<span
								className="truncate text-xs leading-4.5 text-fg-subtle"
								title={path}
							>
								{path}
							</span>
						</span>
						<span className="flex shrink-0 flex-col items-end text-xs leading-4.5 text-fg-subtle tabular-nums">
							<span>{bytes === undefined ? "" : bytesToSize(bytes)}</span>
							<span className="text-fg-faint">
								{unfinished
									? t("settings.storage.leftovers.unfinished")
									: t("settings.storage.leftovers.unlisted")}
							</span>
						</span>
					</label>
				))
			) : (
				<div className={`${settingsRow} text-[13px] text-fg-muted`}>
					{found
						? t("settings.storage.leftovers.empty")
						: t("settings.storage.measuring")}
				</div>
			)}
			<Dialog
				id={DIALOG}
				title={t("settings.storage.leftovers.confirm.title", {
					count: chosen.length,
				})}
				description={t("settings.storage.leftovers.confirm.description")}
			>
				<ul className="flex max-h-72 flex-col gap-1 overflow-y-auto text-xs wrap-anywhere text-fg-muted">
					{chosen.map(({ path }) => (
						<li key={path}>{path}</li>
					))}
				</ul>
				<div className="flex flex-row justify-end gap-2">
					<Button size="sm" onClick={() => closeDialog(DIALOG)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="danger"
						size="sm"
						disabled={deleting || !chosen.length}
						onClick={remove}
					>
						{t("settings.storage.leftovers.confirm.delete", { size })}
					</Button>
				</div>
			</Dialog>
		</SettingsSection>
	);
};

export default LeftoversSection;
