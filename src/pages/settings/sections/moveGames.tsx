import { RiFolderTransferLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { useLibraryGames } from "#components/shell/games.js";
import { useGamesFolderOf, useGameTool } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { PathField } from "#components/ui/field.js";
import { SettingRow } from "#components/ui/settings.js";
import { invokeCommand } from "#lib/core/errors.js";
import { useDiskSpace } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import { isInside, moveJobs, samePath } from "#lib/instance/move.js";
import { inFolder, runningAs } from "#lib/tools/target.js";
import { isPending, type MoveJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

const DIALOG = "move-games-dialog";

/**
 * Settings → Launcher: moves several installed games to another folder or
 * drive at once. Each becomes a queue item of its own.
 */
const MoveGamesRow = ({ storage }: { storage: string }) => {
	const t = useTranslations();
	const { apps, tools } = useRegistry();
	const { entries } = useLibrary();
	const { isInstalled } = useLibraryGames();
	const { isRunning } = useRunning();
	const { downloadState, move } = useDownload();

	const [target, setTarget] = useState("");
	const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
	const [isOpen, setIsOpen] = useState(false);
	// By folder; undefined until read, null when it can't be
	const [sizes, setSizes] = useState<Record<string, number | null>>({});
	const diskSpace = useDiskSpace(target || undefined);

	const pending = downloadState.filter(isPending);
	const moving = pending.filter((i) => i.moveTo).length;

	// The games folder of each game whose tool requires it, by app and
	// instance: it goes there, not to the folder picked here
	const toolOfGame = useGameTool();
	const gamesFolderOf = useGamesFolderOf();
	const [gamesDirs, setGamesDirs] = useState<Map<string, string>>();
	useEffect(() => {
		if (!isOpen) return;
		let live = true;
		Promise.all(
			entries.map(async ({ appId, instanceId }) => {
				const games = await gamesFolderOf(appId, undefined, instanceId);
				return games?.required
					? [[`${appId}/${instanceId}`, games.dir] as const]
					: [];
			}),
		)
			.then((found) => {
				if (live) setGamesDirs(new Map(found.flat()));
			})
			.catch((err) => console.warn("Finding the games folders failed:", err));
		return () => {
			live = false;
		};
	}, [isOpen, entries, gamesFolderOf]);
	const gamesDirFor = (entry: { appId: string; instanceId: string }) =>
		gamesDirs?.get(`${entry.appId}/${entry.instanceId}`);
	// Any other game a tool opens goes where it would install, had the
	// launcher's folder been the one picked here
	const toolFolderFor = (entry: LibraryEntry) => {
		const tool = toolOfGame(entry.appId, entry.instanceId);
		return tool && inFolder(target, `${tool.id}/Games`);
	};

	const jobs =
		target && gamesDirs
			? moveJobs(
					apps,
					entries.filter((e) => !e.own && isInstalled(e.appId, e.instanceId)),
					target,
					(entry) => gamesDirFor(entry) ?? toolFolderFor(entry),
					(entry) => runningAs(apps, tools, entries, entry),
				)
			: [];
	const inGamesDir = (job: MoveJob) => {
		const dir = gamesDirFor(job);
		return !!dir && isInside(job.from, dir);
	};
	const rows = jobs.map((job) => ({
		job,
		entry: entries.find((e) => e.installPath === job.from),
		// Why it can't go right now
		blocked:
			samePath(job.from, job.to) || inGamesDir(job)
				? t("move.games.already_there")
				: entries.some(
							(e) =>
								e.installPath === job.from && isRunning(e.appId, e.instanceId),
						)
					? t("library.playing_now")
					: pending.some((i) => i.installDir === job.from)
						? t("move.games.in_queue")
						: undefined,
	}));
	const chosen = rows.filter(
		({ job, blocked }) => !blocked && picked.has(job.from),
	);
	// On the target's drive; a tool's games folder can be on another
	const needed = chosen.reduce(
		(sum, { job }) =>
			isInside(job.to, target) ? sum + (sizes[job.from] ?? 0) : sum,
		0,
	);

	// Read while the dialog is open: a big library takes a moment
	const folders = isOpen ? jobs.map((job) => job.from).join("\n") : "";
	useEffect(() => {
		if (!folders) return;
		let live = true;
		const dirs = folders.split("\n");
		invokeCommand<(number | null)[]>("folder_sizes", { dirs })
			.then((read) => {
				if (live)
					setSizes(
						Object.fromEntries(dirs.map((dir, i) => [dir, read[i] ?? null])),
					);
			})
			.catch((err) => console.warn("Reading the games' sizes failed:", err));
		return () => {
			live = false;
		};
	}, [folders]);

	if (!entries.length) return null;

	const pickTarget = async () => {
		const folder = await open({
			title: t("move.games.target"),
			directory: true,
			recursive: true,
			defaultPath: target || undefined,
		});
		// The root of a drive will do: every game gets a folder in it
		if (typeof folder === "string") setTarget(folder);
	};

	const start = () => {
		closeDialog(DIALOG);
		// Each failure is reported by the queue, and the next one still goes
		for (const { job } of chosen) move(job).catch(() => {});
	};

	return (
		<>
			<SettingRow
				label={t("move.games.label")}
				hint={
					moving
						? t("move.games.moving", { count: moving })
						: t("move.games.hint")
				}
			>
				<Button
					size="sm"
					onClick={() => {
						setTarget((current) => current || storage);
						setPicked(new Set());
						setIsOpen(true);
						openDialog(DIALOG);
					}}
				>
					<RiFolderTransferLine />
					{t("move.games.open")}
				</Button>
			</SettingRow>
			<Dialog
				id={DIALOG}
				width="lg"
				title={t("move.games.header")}
				description={t("move.games.description")}
				onClose={() => setIsOpen(false)}
			>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="move-games-target" className="text-[13px] text-fg">
						{t("move.games.target")}
					</label>
					<PathField
						id="move-games-target"
						value={target}
						onPick={pickTarget}
					/>
				</div>
				<div className="flex max-h-72 flex-col divide-y divide-line-soft overflow-y-auto rounded-card border border-line bg-surface">
					{rows.map(({ job, entry, blocked }) => {
						const size = sizes[job.from];
						return (
							<label
								key={job.from}
								className={`flex flex-row items-center gap-2.5 px-3 py-2 ${blocked ? "opacity-60" : "cursor-pointer"}`}
							>
								<input
									type="checkbox"
									checked={!blocked && picked.has(job.from)}
									disabled={!!blocked}
									onChange={(event) => {
										const next = new Set(picked);
										if (event.target.checked) next.add(job.from);
										else next.delete(job.from);
										setPicked(next);
									}}
									className="size-4 shrink-0 cursor-pointer accent-accent-400 disabled:cursor-default"
								/>
								<span className="flex min-w-0 grow flex-col">
									<span className="truncate text-[13px] text-fg">
										{entry?.appName}
										<span className="text-fg-subtle">
											{" · "}
											{entry?.instanceName ??
												t("version.label", { version: job.instanceId })}
										</span>
									</span>
									<span
										className="truncate font-mono text-[11px] text-fg-faint"
										title={job.from}
									>
										{job.from}
									</span>
									{!blocked && !isInside(job.to, target) && (
										<span
											className="truncate text-[11px] text-fg-subtle"
											title={job.to}
										>
											{t("move.games.tool_folder", { path: job.to })}
										</span>
									)}
								</span>
								<span className="shrink-0 text-xs text-fg-subtle tabular-nums">
									{blocked ?? (size == null ? "" : bytesToSize(size))}
								</span>
							</label>
						);
					})}
				</div>
				<div className="flex flex-row items-center justify-between gap-4">
					<span className="text-xs text-fg-subtle tabular-nums">
						{diskSpace &&
							t("move.games.space", {
								needed: bytesToSize(needed),
								free: bytesToSize(diskSpace.availableBytes),
							})}
					</span>
					<div className="flex shrink-0 flex-row gap-2">
						<Button size="sm" onClick={() => closeDialog(DIALOG)}>
							{t("common.cancel")}
						</Button>
						<Button
							variant="primary"
							size="sm"
							disabled={!chosen.length}
							onClick={start}
						>
							{t("move.games.start", { count: chosen.length })}
						</Button>
					</div>
				</div>
			</Dialog>
		</>
	);
};

export default MoveGamesRow;
