import BRAND from "#lib/core/brand.js";
import { gameLink, isHttpsUrl } from "#lib/system/links.js";
import type { AppDetails } from "#schema/registry.js";

/**
 * Who a game's link works for:
 * - builtin: everyone with this launcher, whose own registry has the game
 * - anyone: it brings the registry's address along
 * - private: the same, but that address may hold a key (`?token=...`)
 * - owners: only those who have the registry, which has no https address
 */
type ShareReach = "builtin" | "anyone" | "private" | "owners";

const mayHoldKey = (url: string): boolean => {
	const { search, username, password } = new URL(url);
	return !!(search || username || password);
};

/**
 * Whether a link to one of `registry`'s games is of use. A launcher that only
 * ever has one game shows it anyway.
 */
const canShare = (registry: { apps: AppDetails[] } | undefined): boolean =>
	!!registry && (BRAND.customRegistries || registry.apps.length > 1);

/** The link to hand on for a game of the registry at `registryUrl`. */
const shareGame = (
	appId: string,
	instanceId: string | undefined,
	registryUrl: string | undefined,
): { link: string; reach: ShareReach } => {
	const page = BRAND.sharePage || undefined;
	const game = { appId, instanceId };
	// Everyone has it, and a brand may hide its address
	if (registryUrl === BRAND.registry)
		return { link: gameLink(game, page), reach: "builtin" };
	if (!registryUrl || !isHttpsUrl(registryUrl))
		return { link: gameLink(game, page), reach: "owners" };
	return {
		link: gameLink({ ...game, registry: registryUrl }, page),
		reach: mayHoldKey(registryUrl) ? "private" : "anyone",
	};
};

export type { ShareReach };
export { canShare, shareGame };
