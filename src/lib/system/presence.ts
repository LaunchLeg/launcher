import BRAND from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import type { GameProcess } from "#lib/launch/running.js";
import { listedName } from "#lib/library/look.js";
import { getDiscordActivity } from "#lib/settings/preferences.js";
import type { AppDetails } from "#schema/registry.js";

/**
 * Hands the "Discord activity" setting to the backend
 * (src-tauri/src/system/presence.rs) after it changed; the backend reads it itself
 * at startup. The activity's texts are English, as others read them. A build
 * without a Discord application (BRAND_DISCORD_CLIENT_ID) shows no activity.
 */
const syncPresence = async () => {
	if (!BRAND.discord) return;
	await invokeCommand<void>("presence_sync", {
		enabled: await getDiscordActivity(),
	});
};

/**
 * Shows the game just started as the Discord activity, with the time played,
 * until the backend sees it end. Returns what names this launch for
 * `endGamePresence`.
 */
const showGamePresence = async (
	app: AppDetails,
	{ dir, executable, file }: GameProcess,
) => {
	if (!BRAND.discord) return;
	return invokeCommand<number>("presence_game", {
		game: {
			appId: app.id,
			// What the player calls it stays on this computer
			appName: listedName(app),
			icon: app.assets.icon,
			logo: app.assets.logo,
			website: app.links?.website,
			discord: app.links?.discord,
			dir,
			executable,
			file,
		},
	});
};

/**
 * The game of the launch `watch` names (from `showGamePresence`) failed: the
 * activity goes back to the launcher's, unless another game started since.
 */
const endGamePresence = async (watch: number | undefined) => {
	if (!BRAND.discord || watch === undefined) return;
	await invokeCommand<void>("presence_game_ended", { watch });
};

export { endGamePresence, showGamePresence, syncPresence };
