import type { LauncherError } from "#lib/core/errors.js";
import {
	forgetChecksums,
	launchRefresh,
	outdatedDownloads,
} from "#lib/download/checksums.js";
import { downloadId } from "#lib/download/index.js";
import { stopSeeding } from "#lib/download/seeding.js";
import { instanceDownloads, instanceSteps } from "#lib/instance/choices.js";
import { toolGamesDir } from "#lib/instance/dirs.js";
import { folderKeep } from "#lib/instance/keep.js";
import {
	entryVariant,
	hostOs,
	launchFile,
	searchesExecutable,
} from "#lib/instance/variants.js";
import { protonChoice, steamRuntimeFor } from "#lib/launch/compat.js";
import { launchGame } from "#lib/launch/game.js";
import {
	argv,
	envRecord,
	resolveLaunchOptions,
	userLaunchInputs,
} from "#lib/launch/resolve.js";
import type { GameProcess } from "#lib/launch/running.js";
import { hideWhilePlaying, restoreAfterGame } from "#lib/launch/window.js";
import {
	enabledMods,
	inLoadOrder,
	modDownloads,
	modLaunches,
	modSettingsRun,
	modSteps,
	unmetGroups,
} from "#lib/mods/core.js";
import {
	type AskedMod,
	agreeToLaunchMods,
	type ModsAnswer,
} from "#lib/mods/launchConsent.js";
import { reinstallLocalMods } from "#lib/mods/local.js";
import { settleModOrder } from "#lib/mods/settle.js";
import { patchesFor } from "#lib/patches/run.js";
import { endGamePresence, showGamePresence } from "#lib/system/presence.js";
import {
	gamesDirValue,
	gameTool,
	TOOL_VERSION,
	toolApp,
	usesGamesDir,
} from "#lib/tools/core.js";
import { makeGamesDir } from "#lib/tools/gamesDir.js";
import { runArgv, winepath } from "#lib/tools/run.js";
import { inFolder } from "#lib/tools/target.js";
import {
	type DownloadOptions,
	isPatchStep,
	type JobInput,
	type PatchJob,
} from "#schema/download.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	Os,
	PatchDetails,
	ToolDetails,
} from "#schema/registry.js";

/**
 * Launching an instance, and the updates it brings first. Kept apart from
 * the instance page so the steps read in one place; what they act on is
 * passed in (the library, the download queue, the running games), so they
 * can be tried with stand-ins.
 */

/** The instance a launch or update is about. */
interface LaunchTarget {
	appId: string;
	instanceId: string;
	appData: AppDetails;
	instanceData: InstanceDetails;
}

/** What a launch reads and changes in the library. */
interface LaunchLibrary {
	getEntry: (appId: string, instanceId: string) => LibraryEntry | undefined;
	updateEntry: (
		appId: string,
		instanceId: string,
		patch:
			| Partial<LibraryEntry>
			| ((entry: LibraryEntry) => Partial<LibraryEntry>),
	) => Promise<void>;
	getAppSettings: (appId: string) => AppSettings;
}

interface ErrorOptions {
	defaultKey?: string;
	params?: Record<string, unknown>;
}

/** A game that ended with an error after it was started. */
interface StartFailure {
	appId: string;
	instanceId: string;
	// The game's name, as its registry may be gone
	game: string;
	error: LauncherError;
}

interface LaunchContext extends LaunchTarget {
	// The variant the page shows; the install check may find another
	variant: Os | undefined;
	// What the last install check found (see validateInstall)
	detectedVariant: () => Os | undefined;
	// A link's startup parameters, and whether a link asked for the launch
	linkArgs: string[];
	fromLink: boolean;
	// Starts what is on disk: nothing newer is brought first. Install patches
	// that still have to run do bring the files they need.
	withoutUpdates?: boolean;
	// The newer files not brought first: all of them, or only the mods', as the
	// player wants them (see UpdatePolicy). Asked for the game and its tool;
	// what refreshes before every launch still does.
	leftUpdates?: (
		appId: string,
		instanceId: string,
	) => "all" | "mods" | undefined;
	library: LaunchLibrary;
	// Checks the install again; true when it is there
	validateInstall: () => Promise<boolean>;
	resolveInstallDir: () => Promise<string | undefined>;
	// The file to start in `dir`: the registry's, or for an app that names
	// none the one found there and kept (see lib/instance/executable)
	findExecutable: (dir: string, os: Os) => Promise<string | undefined>;
	// Shows why and returns true when the game is running
	blockedByRunningGame: (
		appId: string,
		instanceId: string,
		dir: string,
		executable: string,
	) => Promise<boolean>;
	// Backs the game's saves up before its files change; shows a failure
	backupSaves?: (entry: LibraryEntry) => Promise<void>;
	// Brings back kept files a download left aside (DownloadQueue.restoreKept)
	restoreKept: (installDir: string) => Promise<number>;
	// Rejects when a download or patch failed or was cancelled
	enqueue: (
		steps: JobInput[],
		options: { priority: boolean; now: boolean; patches?: PatchJob },
	) => Promise<void>;
	// Resolves false when the umu-launcher question was closed
	offerUmu: () => Promise<boolean>;
	// Asks about launch mods that are new or changed, of the game or its tool
	askMods: (app: string, mods: AskedMod[]) => Promise<ModsAnswer>;
	running: {
		markStarting: (appId: string, instanceId: string) => void;
		clearStarting: (appId: string, instanceId: string) => void;
		markPreparing: (
			appId: string,
			instanceId: string,
			dir: string,
			executable: string,
		) => void;
	};
	showError: (err: unknown, options?: ErrorOptions) => Promise<LauncherError>;
	// The game was started, and ended with an error
	startFailed: (failure: StartFailure) => void;
	tools: LaunchTools;
}

/** What starting a game a tool opens needs (see prepareTool). */
interface LaunchTools {
	// Every registry's tools
	list: readonly ToolDetails[];
	// The tool's program in `dir`, when it is there
	findProgram: (
		tool: AppDetails,
		entry: LibraryEntry,
		dir: string,
		os: Os,
	) => Promise<string | undefined>;
	// Whether the tool runs, with any game or none; a failed scan says no
	isRunning: (dir: string, executable: string) => Promise<boolean>;
	// Whether files still go into `dir` (the tool installing along with a
	// game, say)
	isBusy: (dir: string) => boolean;
	// Offers the user the tool and installs it; true once it is installed
	install: (tool: ToolDetails) => Promise<boolean>;
}

// HTTPS files whose registry checksum differs from the one recorded when
// they were installed: a new version is out. Those of the instance itself
// and of the mods that install along with it; launch mods refresh at
// every launch anyway.
const trackedDownloads = (
	{ instanceId, appData, instanceData }: LaunchTarget,
	entry: LibraryEntry,
	os: Os,
	dir: string,
): DownloadOptions[] => [
	...instanceDownloads(instanceData, instanceId, dir, os, entry.choices),
	...modDownloads(
		enabledMods(appData, instanceData, entry, os, "install"),
		entry,
		instanceId,
		dir,
		os,
	),
];

const downloadsOf = (steps: JobInput[]): DownloadOptions[] =>
	steps.filter((step): step is DownloadOptions => !isPatchStep(step));

// What an update brings: the outdated files, and when the instance's own
// files are among them, the mods that install along with it, since those
// files can overwrite theirs (as Verify does). The instance's or a mod's
// steps all come again when it has patches, since a patch runs over the
// files as downloaded: its patch tasks in their places and, for the
// instance, the app's install patches. The records of the files that come
// again without being outdated are dropped, so they are checked again on
// disk. `patches` writes the settings of the mods whose files came, after
// them; `mods` lists those mods.
const updateDownloads = async (
	target: LaunchTarget,
	library: Pick<LaunchLibrary, "updateEntry">,
	entry: LibraryEntry,
	os: Os,
	dir: string,
	outdated: DownloadOptions[],
): Promise<{
	downloads: DownloadOptions[];
	steps: JobInput[];
	patches: PatchDetails[];
	mods: string[];
}> => {
	const { appId, instanceId, appData, instanceData } = target;
	const at = {
		appId,
		instanceId,
		installDir: dir,
		os,
		keep: folderKeep(appData),
	};
	const queued = new Set(outdated.map(downloadId));
	// All of them with patches, else only the outdated files
	const pipeline = (steps: JobInput[]) =>
		steps.some(isPatchStep)
			? steps
			: downloadsOf(steps).filter((step) => queued.has(downloadId(step)));
	const ownOutdated = outdated.some((o) => !o.modId);
	const modIds = new Set(outdated.flatMap((o) => (o.modId ? [o.modId] : [])));
	const mods = ownOutdated
		? enabledMods(appData, instanceData, entry, os, "install")
		: enabledMods(appData, instanceData, entry, os).filter((mod) =>
				modIds.has(mod.id),
			);
	const steps = [
		...(ownOutdated
			? pipeline(instanceSteps(appData, instanceData, at, entry.choices))
			: []),
		...inLoadOrder(mods, entry.modOrder).flatMap((mod) => {
			const own = modSteps([mod], entry, at);
			return ownOutdated ? own : pipeline(own);
		}),
	];
	const downloads = downloadsOf(steps);
	const again = downloads.filter((d) => !queued.has(downloadId(d)));
	if (again.length)
		await library.updateEntry(
			appId,
			instanceId,
			forgetChecksums(again.map((d) => d.download)),
		);
	const came = mods.filter((mod) =>
		steps.some((step) => step.modId === mod.id),
	);
	return {
		downloads,
		steps,
		patches: came.flatMap((mod) => {
			const run = modSettingsRun(mod, entry, os);
			return run ? [run] : [];
		}),
		mods: came.map((mod) => mod.id),
	};
};

/** What an instance starts from, once it is ready (see prepareInstance). */
interface Prepared {
	dir: string;
	variant: Os;
	// The file it starts: its program, or a tool's file (launch.file)
	executable: string;
	entry: LibraryEntry | undefined;
}

/**
 * Gets an installed instance ready to start: checks the install, brings
 * what is outdated and runs the patches. Undefined when it can't start, once
 * the reason was shown.
 */
const prepareInstance = async (
	ctx: LaunchContext,
): Promise<Prepared | undefined> => {
	const {
		appId,
		instanceId,
		appData,
		instanceData,
		variant,
		detectedVariant,
		fromLink,
		library,
		validateInstall,
		resolveInstallDir,
		findExecutable,
		blockedByRunningGame,
		restoreKept,
		enqueue,
		showError,
		withoutUpdates,
		leftUpdates,
		askMods,
	} = ctx;
	const target = { appId, instanceId, appData, instanceData };
	// Some error messages name the game they are about
	const errorParams = { game: appData.name };
	// None in the files: where the launcher looks for a program the user can
	// pick one, but not for a file the registry names or gives a pattern for
	const noFile = () =>
		showError(
			searchesExecutable(appData, instanceData)
				? "errors.launcher.executable_not_found"
				: "errors.launcher.file_not_found",
			{ params: errorParams },
		);
	const isInstalled = await validateInstall();
	if (!isInstalled) {
		// The button only shows once installed; a link can come anyway
		if (fromLink)
			await showError("errors.deeplink.not_installed", {
				params: errorParams,
			});
		return;
	}
	const dir = await resolveInstallDir();
	// What the check just found; this render may still predate it
	const launchVariant =
		entryVariant(library.getEntry(appId, instanceId)) ??
		detectedVariant() ??
		variant;
	if (!dir || !launchVariant) {
		await showError("errors.launcher.launch_failed", { params: errorParams });
		return;
	}
	const left = leftUpdates?.(appId, instanceId);
	// First of all: a mod the player says no to has no say in what starts
	const known = library.getEntry(appId, instanceId);
	const consent = await agreeToLaunchMods({
		app: appData,
		instance: instanceData,
		entry: known,
		os: launchVariant,
		byHand: left === "all",
		offline: !!withoutUpdates,
		ask: (mods) => askMods(appData.name, mods),
	});
	if (!consent) return;
	const { held, agreedMods, off } = consent;
	if (
		known &&
		(Object.keys(off).length > 0 ||
			JSON.stringify(known.agreedMods) !== JSON.stringify(agreedMods))
	)
		await library.updateEntry(appId, instanceId, (current) => ({
			agreedMods,
			mods: { ...(current.mods ?? {}), ...off },
		}));
	let launchExecutable = await findExecutable(dir, launchVariant);
	if (!launchExecutable) {
		await noFile();
		return;
	}
	// A game whose executable comes with a mod can't start without one of
	// its required groups' mods
	const unmet = unmetGroups(
		appData,
		instanceData,
		library.getEntry(appId, instanceId),
		launchVariant,
	);
	if (unmet.length) {
		await showError("errors.launcher.required_mod", {
			params: { ...errorParams, group: unmet.map((g) => g.name).join(", ") },
		});
		return;
	}
	// The steps below overwrite files the running game has locked
	if (await blockedByRunningGame(appId, instanceId, dir, launchExecutable))
		return;
	// Kept files a download put aside and could not bring back, such as
	// when the launcher closed during it: the game needs them in place
	try {
		await restoreKept(dir);
	} catch (err) {
		await showError(err, { params: errorParams });
		return;
	}
	const entry = library.getEntry(appId, instanceId);
	// Files a newer version of is out (see trackedDownloads), and the
	// mods that refresh their files before every launch. HTTPS files
	// download right away, Steam ones jump the queue. A failure is
	// reported by the download manager and cancels the launch: the
	// game does not start on files the registry replaced, unless the user
	// chose to go without updates.
	// Install patches that didn't all run last time bring the
	// instance's own files again, and run in their places. None left in
	// the registry: nothing to catch up on.
	const at = {
		appId,
		instanceId,
		installDir: dir,
		os: launchVariant,
		keep: folderKeep(appData),
	};
	const ownPatches = instanceSteps(
		appData,
		instanceData,
		at,
		entry?.choices,
	).filter(isPatchStep);
	// A tool whose games folder is another than its config names, or was
	// never put into it: its patches write it again (see DownloadQueue)
	const gamesDirMoved =
		!!entry &&
		ownPatches.some((step) => usesGamesDir(step.patch)) &&
		gamesDirValue(await toolGamesDir(appId, library.getAppSettings(appId))) !==
			entry.gamesDir;
	const pendingPatches =
		(!!entry?.patchesPending || gamesDirMoved) && ownPatches.length > 0;
	if (entry?.patchesPending && !pendingPatches)
		await library
			.updateEntry(appId, instanceId, { patchesPending: undefined })
			.catch(() => {});
	const updates = entry
		? await updateDownloads(target, library, entry, launchVariant, dir, [
				...(pendingPatches
					? instanceDownloads(
							instanceData,
							instanceId,
							dir,
							launchVariant,
							entry.choices,
						)
					: []),
				...(withoutUpdates || left === "all"
					? []
					: await outdatedDownloads(
							trackedDownloads(target, entry, launchVariant, dir).filter(
								(download) => left !== "mods" || !download.modId,
							),
							entry,
						).catch((err) => {
							console.warn("Checking for updates failed:", err);
							return [];
						})),
			])
		: { downloads: [], steps: [], patches: [], mods: [] };
	// The launch mods' steps, without the archives that are still current;
	// their tasks run every time. One the player didn't agree to stays as it is.
	const launchSteps = modSteps(
		inLoadOrder(
			enabledMods(appData, instanceData, entry, launchVariant, "launch").filter(
				(mod) => !held.has(mod.id),
			),
			entry?.modOrder,
		),
		entry,
		at,
	);
	const refreshed = new Set(
		withoutUpdates ? [] : await launchRefresh(downloadsOf(launchSteps), entry),
	);
	const steps = [
		...updates.steps,
		...launchSteps.filter((step) => isPatchStep(step) || refreshed.has(step)),
	];
	// Then every used mod's settings, so values the user set are back in
	// files a download replaced, and the patches that run before every
	// launch
	const patches = [
		...enabledMods(appData, instanceData, entry, launchVariant).flatMap(
			(mod) => {
				const run = modSettingsRun(mod, entry, launchVariant);
				return run ? [run] : [];
			},
		),
		...patchesFor(appData, instanceData, launchVariant, "launch"),
	];
	const downloads = downloadsOf(steps);
	if (entry && updates.steps.length) await ctx.backupSaves?.(entry);
	if (steps.length || patches.length) {
		try {
			await enqueue(steps, {
				priority: true,
				now: true,
				patches: { appId, instanceId, installDir: dir, patches },
			});
		} catch {
			return;
		}
		// An update may have taken the file the game started from
		const updated = downloads.length
			? await findExecutable(dir, launchVariant)
			: launchExecutable;
		if (!updated) {
			await noFile();
			return;
		}
		launchExecutable = updated;
		// The instance's own files came again: the user's mods go back over
		// them. One that fails is reported; the game still starts.
		if (downloads.some((d) => !d.modId))
			await reinstallLocalMods(
				{ appId, instanceId },
				dir,
				() => library.getEntry(appId, instanceId),
				(change) => library.updateEntry(appId, instanceId, change),
			).catch((err) => showError(err, { params: errorParams }));
		// A mod that came again wrote over the ones that win over it
		if (downloads.length)
			await settleModOrder(target, launchVariant, {
				getEntry: library.getEntry,
				updateEntry: library.updateEntry,
				enqueue: (steps, options) =>
					enqueue(steps, { ...options, priority: true, now: true }),
				keep: folderKeep(appData),
			}).catch((err) => console.warn("Putting the mods in order failed:", err));
	}
	return {
		dir,
		variant: launchVariant,
		executable: launchExecutable,
		entry: library.getEntry(appId, instanceId) ?? entry,
	};
};

/** A tool's program, ready to open a game (see startInstance). */
interface Through {
	tool: ToolDetails;
	prepared: Prepared;
}

/** What starting a prepared instance takes of a launch. */
type StartContext = LaunchTarget &
	Pick<
		LaunchContext,
		"linkArgs" | "library" | "offerUmu" | "running" | "startFailed"
	> & { tools: Pick<LaunchTools, "list"> };

/**
 * Starts a prepared instance: its program, or for a game a tool opens, the
 * tool's program with the game's file. The tool's entry gives the
 * environment, wrapper, Proton and Steam Linux Runtime; the game's
 * arguments, presets', mods' and a link's, go where its run has `{args}`.
 */
const startInstance = async (
	ctx: StartContext,
	game: Prepared,
	through?: Through,
): Promise<void> => {
	const {
		appId,
		instanceId,
		appData,
		instanceData,
		linkArgs,
		library,
		offerUmu,
		running,
		startFailed,
	} = ctx;
	const { entry } = game;
	// Everything the game starts with, in the order lib/launch/resolve gives:
	// the base arguments, the presets', the mods', then a link's last
	const resolved = resolveLaunchOptions({
		app: appData,
		instance: instanceData,
		os: game.variant,
		installDir: game.dir,
		mods: modLaunches(
			enabledMods(appData, instanceData, entry, game.variant),
			entry,
			game.variant,
			game.dir,
		),
		user: userLaunchInputs(library.getAppSettings(appId), entry),
		linkArgs,
	});
	// What runs: the game, or the tool that opens it
	const run = through?.prepared ?? game;
	const runApp = through ? toolApp(through.tool) : appData;
	const runInstance = through ? runApp.instances[0] : instanceData;
	const runEntry = run.entry;
	// Windows files on Linux run through Proton
	const throughProton = hostOs() === "linux" && run.variant === "windows";
	if (throughProton && !(await offerUmu())) return;
	// The tool that starts, with a game or on its own
	const toolStarted =
		through?.tool ?? ctx.tools.list.find((tool) => tool.id === appId);
	const gamesDir = toolStarted?.run
		? await toolGamesDir(toolStarted.id, library.getAppSettings(toolStarted.id))
		: undefined;
	if (gamesDir) await makeGamesDir(gamesDir);
	let extraArgs = argv(resolved);
	let env = envRecord(resolved);
	let process: GameProcess = { dir: game.dir, executable: game.executable };
	if (through) {
		const { tool } = through;
		const own = resolveLaunchOptions({
			app: runApp,
			instance: runInstance,
			os: run.variant,
			installDir: run.dir,
			user: userLaunchInputs(library.getAppSettings(tool.id), runEntry),
		});
		const file = inFolder(game.dir, game.executable);
		// A Windows tool on Linux sees the files on Wine's Z: drive
		const seen = (path: string) => (throughProton ? winepath(path) : path);
		extraArgs = [
			...argv(own),
			...runArgv(
				tool.run?.args ?? [],
				run.variant,
				{
					file: seen(file),
					gameDir: seen(game.dir),
					installDir: seen(run.dir),
					gamesDir: seen(gamesDir ?? ""),
				},
				extraArgs,
			),
		];
		env = { ...envRecord(own), ...env };
		process = { dir: run.dir, executable: run.executable, file };
	}
	// On Linux what was started is the game, or what runs it: once it
	// ends, nothing is starting any more. (On Windows it may hand over to
	// another program, or be one that `start` hands the game off to: only a
	// failure says that nothing is.)
	let ended = false;
	// This launch's Discord activity, once shown
	let presence: number | undefined;
	// A game may change its own files, which a seeding torrent would then
	// share wrong (see lib/download/seeding)
	for (const dir of new Set([game.dir, run.dir]))
		await stopSeeding(dir).catch((err) =>
			console.warn("Stopping the seeding failed:", err),
		);
	const started = await launchGame(run.dir, run.executable, {
		args: "",
		extraArgs,
		variant: run.variant,
		env,
		proton: throughProton ? await protonChoice(runEntry) : undefined,
		steamRuntime: steamRuntimeFor(runApp, runInstance, runEntry),
		wrapper: runEntry?.wrapper,
		logName: `${appId}-${instanceId}`,
		onFailure: (error) => {
			ended = true;
			running.clearStarting(appId, instanceId);
			// The error shows in the window, so it comes back first
			restoreAfterGame().catch(() => {});
			endGamePresence(presence).catch(() => {});
			startFailed({ appId, instanceId, game: appData.name, error });
		},
		onExit: () => {
			if (hostOs() !== "linux") return;
			ended = true;
			running.clearStarting(appId, instanceId);
			restoreAfterGame().catch(() => {});
		},
	});
	// Bridge the gap until the process shows up in a scan
	if (started && !ended) {
		// The window gets out of the way as the setting says; the backend
		// brings it back once the game ended
		await hideWhilePlaying(process).catch((err) =>
			console.warn("Hiding the window failed:", err),
		);
		// The Discord activity shows the game until the backend sees it end
		if (!ended)
			presence = await showGamePresence(appData, process).catch((err) => {
				console.warn("Showing the Discord activity failed:", err);
				return undefined;
			});
		// It ended meanwhile, before there was a window or an activity to put back
		if (ended) {
			restoreAfterGame().catch(() => {});
			endGamePresence(presence).catch(() => {});
			return;
		}
		running.markStarting(appId, instanceId);
		// umu-run counts as the game at once, then may prepare the
		// Steam Linux Runtime for minutes before Wine starts
		if (started === "umu" && throughProton)
			running.markPreparing(appId, instanceId, run.dir, run.executable);
	}
};

/**
 * Gets the tool a game opens in ready: installed (the user is offered it),
 * then updated and patched like any instance, unless a game on it runs.
 * Undefined when the game can't start, once the reason was shown.
 */
const prepareTool = async (
	ctx: LaunchContext,
	picked: string | undefined,
): Promise<Through | undefined> => {
	const { appData, instanceData, library, tools, showError } = ctx;
	const installed = (toolId: string) =>
		!!library.getEntry(toolId, TOOL_VERSION);
	const tool = gameTool(appData, tools.list, installed, {
		instance: instanceData,
		picked,
	});
	if (!tool) {
		await showError("errors.launcher.no_tool", {
			params: {
				game: appData.name,
				platform: appData.platform ?? instanceData.launch?.tool ?? "",
			},
		});
		return;
	}
	if (!installed(tool.id) && !(await tools.install(tool))) return;
	const entry = library.getEntry(tool.id, TOOL_VERSION);
	const asApp = toolApp(tool);
	const instance = asApp.instances[0];
	const os = entryVariant(entry);
	const missing = async () => {
		await showError("errors.launcher.tool_missing", {
			params: { game: appData.name, tool: tool.name },
		});
		return undefined;
	};
	if (!entry || !os) return missing();
	// Its files are still coming: a program found now may be half there
	if (tools.isBusy(entry.installPath)) {
		await showError("errors.launcher.tool_installing", {
			params: { game: appData.name, tool: tool.name },
		});
		return;
	}
	const program = (dir: string, variant: Os) =>
		tools.findProgram(
			asApp,
			library.getEntry(tool.id, TOOL_VERSION) ?? entry,
			dir,
			variant,
		);
	const executable = await program(entry.installPath, os);
	if (!executable) return missing();
	// A game on it runs: its files are left as they are, and it opens
	// another game as it is
	if (await tools.isRunning(entry.installPath, executable))
		return {
			tool,
			prepared: { dir: entry.installPath, variant: os, executable, entry },
		};
	const prepared = await prepareInstance({
		...ctx,
		appId: tool.id,
		instanceId: TOOL_VERSION,
		appData: asApp,
		instanceData: instance,
		variant: os,
		detectedVariant: () => os,
		linkArgs: [],
		fromLink: false,
		validateInstall: async () => {
			const found = !!(await program(entry.installPath, os));
			if (!found) await missing();
			return found;
		},
		resolveInstallDir: async () =>
			library.getEntry(tool.id, TOOL_VERSION)?.installPath,
		findExecutable: program,
	});
	return prepared && { tool, prepared };
};

/**
 * What the Launch button does, once no other launch is under way: checks
 * the install, brings what is outdated, runs the patches, then starts the
 * game. A game a tool opens then gets its tool ready. A link adds its own
 * startup parameters and wants to hear when the instance is not installed.
 * Throws what the caller should show.
 */
const launchInstance = async (ctx: LaunchContext): Promise<void> => {
	const { appData, instanceData } = ctx;
	const game = await prepareInstance(ctx);
	if (!game) return;
	if (!launchFile(appData, instanceData)) return startInstance(ctx, game);
	const through = await prepareTool(ctx, game.entry?.tool);
	if (through) await startInstance(ctx, game, through);
};

export type {
	LaunchContext,
	LaunchLibrary,
	LaunchTarget,
	LaunchTools,
	StartFailure,
};
export { launchInstance, startInstance, trackedDownloads, updateDownloads };
