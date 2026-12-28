import {
	RiCloseLine,
	RiDeleteBinLine,
	RiFolderTransferLine,
	RiRefreshLine,
	RiShieldCheckLine,
	RiStackLine,
} from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { openGameCollections } from "#components/dialogs/collections.js";
import { openMoveGames } from "#components/dialogs/moveGames.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { useUpdates } from "#components/providers/updates.js";
import useFolderSizes from "#components/shell/sizes.js";
import { useToolGames } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import { verifyInstance } from "#lib/instance/actions.js";
import { isSupportedInstance } from "#lib/instance/choices.js";
import { entryExecutable, uninstallEntry } from "#lib/instance/uninstall.js";
import { entryVariant } from "#lib/instance/variants.js";
import { gameKey } from "#lib/launch/running.js";
import type { LibraryGame } from "#lib/library/catalog.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

const UNINSTALL_DIALOG = "uninstall-games-dialog";
const NOT_GAME = "errors.launcher.uninstall_not_game";

interface Installed {
	app: AppDetails;
	entry: LibraryEntry;
	key: string;
}

interface SelectionBarProps {
	// The games selected, at least one
	games: LibraryGame[];
	onClear: () => void;
}

/** What to do with the games selected in the library, at its bottom. */
const SelectionBar = ({ games, onClear }: SelectionBarProps) => {
	const t = useTranslations();
	const { showError, errorText } = useErrors();
	const { entries, getEntry, updateEntry, removeEntry } = useLibrary();
	const { toolOf, isUnlisted } = useRegistry();
	const { isInstalled } = useLibraryGames();
	const { isRunning, checkRunning } = useRunning();
	const { downloadState, enqueue } = useDownload();
	const { updates, update } = useUpdates();
	const { backupBefore } = useSaves();
	const toolGames = useToolGames();
	const [busy, setBusy] = useState(false);
	const [asking, setAsking] = useState(false);
	// Why some of the games are still there, by their key
	const [failed, setFailed] = useState<Record<string, string>>({});

	// Escape leaves the selection, unless it closes something over the page
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.key === "Escape" &&
				!event.defaultPrevented &&
				!document.querySelector("dialog[open], [popover]:popover-open")
			)
				onClear();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onClear]);

	const installed = games.flatMap(({ app, entries }) =>
		entries.map(
			(entry): Installed => ({
				app,
				entry,
				key: gameKey(entry.appId, entry.instanceId),
			}),
		),
	);
	const blockedBy = ({ entry }: Installed) =>
		isRunning(entry.appId, entry.instanceId)
			? t("library.playing_now")
			: downloadState.some(
						(item) => isPending(item) && item.installDir === entry.installPath,
					)
				? t("move.games.in_queue")
				: undefined;
	const free = installed.filter((item) => !blockedBy(item));
	const outdated = updates.filter(({ appId, instanceId }) =>
		free.some(
			({ entry }) => entry.appId === appId && entry.instanceId === instanceId,
		),
	);
	const verifiable = free.flatMap(({ app, entry }) => {
		const { appId, instanceId } = entry;
		const instance = app.instances.find(
			({ version }) => version === instanceId,
		);
		const os = entryVariant(entry);
		return instance &&
			os &&
			!entry.own &&
			isInstalled(appId, instanceId) &&
			!isUnlisted(appId, instanceId) &&
			isSupportedInstance(app, instance)
			? [
					{
						target: { appId, instanceId, appData: app, instanceData: instance },
						entry,
						os,
					},
				]
			: [];
	});
	const movable = free.filter(
		({ entry }) => !entry.own && isInstalled(entry.appId, entry.instanceId),
	);
	const sizes = useFolderSizes(
		asking
			? installed
					.filter(({ entry }) => !entry.own)
					.map(({ entry }) => entry.installPath)
			: [],
	);
	const freed = free.reduce(
		(sum, { entry }) =>
			entry.own ? sum : sum + (sizes.get(entry.installPath) ?? 0),
		0,
	);

	const isPlayed = ({ app, entry }: Pick<Installed, "app" | "entry">) => {
		const executable = entryExecutable(app, entry);
		return executable
			? checkRunning(
					entry.appId,
					entry.instanceId,
					entry.installPath,
					executable,
				).catch(() => false)
			: false;
	};

	const run = async (action: () => Promise<void>) => {
		setBusy(true);
		try {
			await action();
		} finally {
			setBusy(false);
		}
	};
	const updateGames = () =>
		run(async () => {
			for (const target of outdated) await update(target);
			onClear();
		});
	const verifyGames = () =>
		run(async () => {
			for (const { target, entry, os } of verifiable) {
				if (await isPlayed({ app: target.appData, entry })) continue;
				try {
					await backupBefore(entry, "verify");
				} catch (err) {
					// Without its backup the game stays as it is
					await showError(err, { params: { game: target.appData.name } });
					continue;
				}
				verifyInstance(target, entry, os, { getEntry, updateEntry, enqueue });
			}
			onClear();
		});
	const uninstallGames = () =>
		run(async () => {
			const left: Record<string, string> = {};
			// Each one uninstalled is no longer another game to keep
			let kept = entries;
			for (const { app, entry, key } of free) {
				try {
					if (await isPlayed({ app, entry })) {
						left[key] = t("library.playing_now");
						continue;
					}
					if (!entry.own) await backupBefore(entry, "uninstall");
					await uninstallEntry(app, entry, { entries: kept, removeEntry });
					kept = kept.filter(
						({ appId, instanceId }) =>
							appId !== entry.appId || instanceId !== entry.instanceId,
					);
				} catch (err) {
					console.warn(`Uninstalling ${key} failed:`, err);
					const error = toLauncherError(
						err,
						"errors.launcher.uninstall_failed",
					);
					// Its own settings can delete the folder anyway
					left[key] =
						error.key === NOT_GAME
							? t("selection.not_game")
							: errorText(error, { params: { game: app.name } });
				}
			}
			setFailed(left);
			if (Object.keys(left).length) return;
			closeDialog(UNINSTALL_DIALOG);
			if (free.length === installed.length) onClear();
		});

	return (
		<>
			<section
				aria-label={t("selection.label")}
				className="sticky bottom-0 z-20 mt-auto flex shrink-0 flex-row flex-wrap items-center gap-x-1.5 gap-y-2 border-t border-line bg-raised py-2.5 pr-10 pl-6 shadow-(--shadow-overlay)"
			>
				<span
					role="status"
					className="me-auto text-[13px] font-medium text-fg tabular-nums"
				>
					{t("selection.count", { count: games.length })}
				</span>
				<Button
					size="sm"
					disabled={busy || !outdated.length}
					onClick={updateGames}
				>
					<RiRefreshLine />
					{t("version.update")}
				</Button>
				<Button
					size="sm"
					disabled={busy || !verifiable.length}
					onClick={verifyGames}
				>
					<RiShieldCheckLine />
					{t("settings.instance.verify")}
				</Button>
				<Button
					size="sm"
					disabled={busy || !movable.length}
					onClick={() =>
						openMoveGames({
							from: movable.map(({ entry }) => entry.installPath),
							onStart: onClear,
						})
					}
				>
					<RiFolderTransferLine />
					{t("selection.move")}
				</Button>
				<Button
					size="sm"
					disabled={busy}
					onClick={() => openGameCollections(...games.map(({ app }) => app))}
				>
					<RiStackLine />
					{t("collections.menu")}
				</Button>
				<Button
					size="sm"
					variant="destructive"
					disabled={busy || !free.length}
					onClick={() => {
						setFailed({});
						setAsking(true);
						openDialog(UNINSTALL_DIALOG);
					}}
				>
					<RiDeleteBinLine />
					{t("selection.uninstall")}
				</Button>
				<Button
					size="icon"
					variant="ghost"
					title={t("selection.clear")}
					aria-label={t("selection.clear")}
					onClick={onClear}
				>
					<RiCloseLine />
				</Button>
			</section>
			<Dialog
				id={UNINSTALL_DIALOG}
				width="md"
				title={t("selection.confirm.title", { count: free.length })}
				description={t("selection.confirm.description")}
				dismissible={!busy}
				onClose={() => setAsking(false)}
			>
				<ul className="flex max-h-72 flex-col divide-y divide-line-soft overflow-y-auto rounded-card border border-line bg-surface">
					{installed.map((item) => {
						const { app, entry, key } = item;
						const blocked = blockedBy(item);
						const size = sizes.get(entry.installPath);
						const opened = toolOf(app.id) ? toolGames(app.id).length : 0;
						const about = entry.own
							? t("library.own.remove.hint")
							: opened
								? t("settings.instance.uninstall_tool", { count: opened })
								: entry.installPath;
						return (
							<li
								key={key}
								className={`flex flex-row items-center gap-3 px-3 py-2 ${blocked ? "opacity-60" : ""}`}
							>
								<span className="flex min-w-0 grow flex-col">
									<span className="truncate text-[13px] text-fg">
										{app.name}
										{entry.instanceName && !entry.own && (
											<span className="text-fg-subtle">
												{` · ${entry.instanceName}`}
											</span>
										)}
									</span>
									<span className="text-[11px] text-fg-faint wrap-anywhere">
										{about}
									</span>
									{failed[key] && (
										<span role="alert" className="text-xs text-danger-fg">
											{failed[key]}
										</span>
									)}
								</span>
								<span className="shrink-0 text-xs text-fg-subtle tabular-nums">
									{blocked ?? (size && !entry.own ? bytesToSize(size) : "")}
								</span>
							</li>
						);
					})}
				</ul>
				<div className="flex flex-row items-center justify-between gap-4">
					<span className="text-xs text-fg-subtle tabular-nums">
						{freed > 0 &&
							t("selection.confirm.freed", { size: bytesToSize(freed) })}
					</span>
					<div className="flex shrink-0 flex-row gap-2">
						<Button
							size="sm"
							disabled={busy}
							onClick={() => closeDialog(UNINSTALL_DIALOG)}
						>
							{t("common.cancel")}
						</Button>
						<Button
							size="sm"
							variant="danger"
							disabled={busy || !free.length}
							onClick={uninstallGames}
						>
							{t("version.uninstall.button")}
						</Button>
					</div>
				</div>
			</Dialog>
		</>
	);
};

export default SelectionBar;
