import { appConfigDir, join } from "@tauri-apps/api/path";
import { exists, remove } from "@tauri-apps/plugin-fs";
import {
	emptyState,
	type SyncState,
	syncStateSchema,
} from "#lib/cloud/sync.js";
import { invokeCommand } from "#lib/core/errors.js";
import { readLibraryFile, writeLibraryFile } from "#lib/data/library.js";
import type { SavesRequest } from "#lib/instance/saves.js";

/* The cloud's commands (src-tauri/src/cloud), and what sync remembers. */

interface CloudStatus {
	url: string;
	id: string;
	username: string;
	displayName: string | null;
	// What the server can do, and what this launcher was allowed
	features: string[];
	scopes: string[];
	storage: { usedBytes: number; quotaBytes: number } | null;
}

/** A backup only the cloud has. */
interface CloudBackup {
	id: string;
	instanceId: string;
	reason: string;
	created: number;
	size: number;
	files: number;
	name: string;
	computer: string;
}

interface CloudGame {
	id: string;
	name: string;
	registryUrl?: string;
}

/** Whether the server has it and lets this launcher use it. */
const canUse = (status: CloudStatus | undefined, what: "saves" | "data") =>
	!!status?.features.includes(what) && status.scopes.includes(what);

/** Opens the server's page that connects this launcher. */
const connectCloud = (url: string) =>
	invokeCommand<void>("cloud_connect", { url, scheme: __BRAND__.scheme });

const finishCloud = (code: string, state?: string) =>
	invokeCommand<CloudStatus>("cloud_finish", { code, state });

const cloudStatus = async (check: boolean) =>
	(await invokeCommand<CloudStatus | null>("cloud_status", { check })) ??
	undefined;

/** Resolves with whether the server was told. */
const disconnectCloud = () => invokeCommand<boolean>("cloud_disconnect");

const openCloudPanel = () => invokeCommand<void>("cloud_panel");

const fetchCloudData = () =>
	invokeCommand<{ revision: number; data: unknown }>("cloud_data");

const sendCloudData = (revision: number, data: unknown) =>
	invokeCommand<number>("cloud_save_data", { revision, data });

const sendBackups = (games: CloudGame[]) =>
	invokeCommand<{ sent: number; tooLarge: number }>("cloud_upload_backups", {
		games,
	});

/** Brings another computer's newer saves to the backups here. */
const fetchNewerSaves = (request: SavesRequest) =>
	invokeCommand<void>("cloud_fetch_newer", { request });

const listCloudBackups = (appId: string) =>
	invokeCommand<CloudBackup[]>("cloud_backups", { appId });

/** Resolves with the name of its file among the backups here. */
const fetchCloudBackup = (appId: string, id: string) =>
	invokeCommand<string>("cloud_fetch_backup", { appId, id });

const statePath = async () => join(await appConfigDir(), "cloud-sync.json");

const accountKey = ({ url, id }: CloudStatus) => `${url}#${id}`;

/** What sync remembers of this account, and nothing of another. */
const loadSyncState = async (status: CloudStatus): Promise<SyncState> => {
	const account = accountKey(status);
	const saved = await readLibraryFile(await statePath(), syncStateSchema);
	return saved?.account === account ? saved : emptyState(account);
};

const saveSyncState = async (state: SyncState) =>
	writeLibraryFile(await statePath(), state);

const forgetSyncState = async () => {
	const path = await statePath();
	if (await exists(path)) await remove(path);
};

export type { CloudBackup, CloudGame, CloudStatus };
export {
	canUse,
	cloudStatus,
	connectCloud,
	disconnectCloud,
	fetchCloudBackup,
	fetchCloudData,
	fetchNewerSaves,
	finishCloud,
	forgetSyncState,
	listCloudBackups,
	loadSyncState,
	openCloudPanel,
	saveSyncState,
	sendBackups,
	sendCloudData,
};
