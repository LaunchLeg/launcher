import { mkdir } from "@tauri-apps/plugin-fs";

/**
 * Makes a tool's games folder: its config names it before the first game is
 * there, and an emulator complains about one that is missing. One that can't
 * be made (its drive is unplugged) keeps nothing from starting.
 */
const makeGamesDir = (dir: string): Promise<void> =>
	mkdir(dir, { recursive: true }).catch((err) =>
		console.warn("Making the games folder failed:", err),
	);

export { makeGamesDir };
