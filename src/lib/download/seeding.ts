import { invokeCommand } from "#lib/core/errors.js";

/**
 * A torrent seeding once it finished, with the setting on (see
 * src-tauri/src/providers/torrent/seed.rs). Nothing seeds across runs.
 */
interface SeedInfo {
	// The instance folder, as the backend resolved it
	dir: string;
	// The torrent's name
	name: string;
	size: number;
	uploaded: number;
	// Bytes per second now
	uploadRate: number;
	// It stops once it shared its size times this, or when no time is left
	ratio: number;
	secondsLeft: number;
}

const listSeeding = () => invokeCommand<SeedInfo[]>("list_seeding");

/**
 * Stops what seeds in the instance folder `dir`. The backend does this
 * itself before anything writes there; the frontend before a game starts,
 * which may change its own files.
 */
const stopSeeding = (dir: string) =>
	invokeCommand<number>("stop_seeding", { dir });

export type { SeedInfo };
export { listSeeding, stopSeeding };
