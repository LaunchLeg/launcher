import { Channel } from "@tauri-apps/api/core";
import { platform } from "@tauri-apps/plugin-os";
import { useCallback, useEffect, useState } from "react";
import { invokeCommand } from "#lib/core/errors.js";
import type { ProtonChoice } from "#lib/launch/game.js";
import { getProtonTool } from "#lib/settings/preferences.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	SteamRuntime,
} from "#schema/registry.js";

/*
 * Running games on Linux: the Proton builds the launcher found, umu-launcher,
 * and the Steam Linux Runtime for native games. Everything is looked up by
 * the backend (launcher/compat).
 */

type ToolSource =
	| "steam"
	| "compatibilitytools"
	| "system"
	| "heroic"
	| "lutris"
	| "custom";

interface ToolInfo {
	name: string;
	// The folder holding the `proton` script
	path: string;
	source: ToolSource;
	// umu needs the build's toolmanifest.vdf; without it Proton runs directly
	hasManifest: boolean;
}

interface UmuInfo {
	path: string;
	// "system": a distro package and the like; "managed": the launcher's copy
	source: "system" | "managed";
	version?: string;
}

// A Steam Linux Runtime generation (not "none")
type RuntimeKind = Exclude<SteamRuntime, "none">;

const RUNTIME_KINDS: RuntimeKind[] = ["scout", "soldier", "sniper", "steamrt4"];

interface RuntimeStatus {
	kind: RuntimeKind;
	// What a game asking for it runs with: Steam's container runtime, scout's
	// runtime that comes with the Steam client, umu-launcher (downloads it on
	// first use) or the launcher's own scout copy. None: it would not start.
	provider?: "steam" | "steamScript" | "umu" | "launcher";
	path?: string;
}

interface ScoutInfo {
	// Its run.sh
	path: string;
	version: string;
}

interface ScoutProgress {
	downloaded: number;
	total?: number;
	// Downloaded; now unpacking
	unpacking: boolean;
}

interface CompatStatus {
	tools: ToolInfo[];
	// The build "Automatic" uses
	automatic?: string;
	umu?: UmuInfo;
	// The umu version the launcher installs
	umuVersion: string;
	// major.minor of the host's python3
	python?: string;
	runtimes: RuntimeStatus[];
	// The launcher's own scout runtime
	scout?: ScoutInfo;
}

/** umu-launcher needs Python 3.10 or newer on the host. */
const pythonSupportsUmu = (version: string | undefined) => {
	const [major, minor] = (version ?? "").split(".").map(Number);
	return major > 3 || (major === 3 && minor >= 10);
};

const compatStatus = () => invokeCommand<CompatStatus>("compat_status");

/** The Proton build in a folder the user picked; fails when there is none. */
const inspectTool = (path: string) =>
	invokeCommand<ToolInfo>("compat_inspect", { path });

const installUmu = () => invokeCommand<UmuInfo>("umu_install");

const removeUmu = () => invokeCommand<void>("umu_remove");

/** Downloads Valve's scout runtime (about 61 MB) for native games. */
const installScout = (onProgress?: (progress: ScoutProgress) => void) => {
	const channel = new Channel<ScoutProgress>();
	channel.onmessage = (progress) => onProgress?.(progress);
	return invokeCommand<ScoutInfo>("scout_install", { channel });
};

const removeScout = () => invokeCommand<void>("scout_remove");

/**
 * The Steam Linux Runtime the registry gives a native Linux game: the
 * instance's, else the app's. Not set: none.
 */
const registrySteamRuntime = (
	app: AppDetails | undefined,
	instance: InstanceDetails | undefined,
): SteamRuntime =>
	instance?.launch?.steam?.runtime ?? app?.launch?.steam?.runtime ?? "none";

/** The one the game runs in: the user's choice for the instance, else the registry's. */
const steamRuntimeFor = (
	app: AppDetails | undefined,
	instance: InstanceDetails | undefined,
	entry: LibraryEntry | undefined,
): SteamRuntime => entry?.steamRuntime ?? registrySteamRuntime(app, instance);

/**
 * How an instance's Windows files run through Proton on Linux: the same
 * build and prefix for launching, the prefix tools and Stop.
 */
const protonChoice = async (
	entry: LibraryEntry | undefined,
): Promise<ProtonChoice> => ({
	tool: entry?.protonTool,
	legacy: entry?.protonVersion,
	default: await getProtonTool().catch(() => undefined),
	prefix: entry?.protonPrefix?.trim() || undefined,
	log: entry?.protonLog,
});

/**
 * Checks a prefix folder before it is saved: it may not be the home
 * folder, the instance's folder or the launcher's, nor hold one of them.
 * Resolves with where it really is.
 */
const checkPrefix = (path: string, installDir: string) =>
	invokeCommand<string>("compat_check_prefix", { path, installDir });

/**
 * Empties a Windows instance's prefix, so the next launch makes a new one.
 * Fails for a folder that does not look like a prefix. Resolves false when
 * there was none yet.
 */
const resetPrefix = (exe: string, installDir: string, prefix?: string) =>
	invokeCommand<boolean>("compat_reset_prefix", {
		request: { exe, installDir, prefix },
	});

/** What Linux has for Windows games; nothing is looked up on other systems. */
const useCompatStatus = () => {
	const linux = platform() === "linux";
	const [status, setStatus] = useState<CompatStatus>();
	const [loading, setLoading] = useState(linux);
	const [error, setError] = useState<unknown>();

	const refresh = useCallback(async () => {
		if (!linux) return;
		setLoading(true);
		try {
			setStatus(await compatStatus());
			setError(undefined);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, [linux]);

	useEffect(() => {
		refresh();
	}, [refresh]);

	return { linux, status, loading, error, refresh };
};

export type {
	CompatStatus,
	RuntimeKind,
	RuntimeStatus,
	ScoutInfo,
	ScoutProgress,
	ToolInfo,
	ToolSource,
	UmuInfo,
};
export {
	checkPrefix,
	compatStatus,
	inspectTool,
	installScout,
	installUmu,
	protonChoice,
	pythonSupportsUmu,
	RUNTIME_KINDS,
	registrySteamRuntime,
	removeScout,
	removeUmu,
	resetPrefix,
	steamRuntimeFor,
	useCompatStatus,
};
