/*
 * Small copies of the pictures registries list, for where a picture shows
 * small. Registries give the largest one there is, which takes many times as
 * long to load: a Steam screenshot is 1920 px wide, and a SteamGridDB hero can
 * be several megabytes. Both sites serve smaller copies under addresses that
 * follow from the picture's own.
 */

// .../ss_<hash>.jpg, also .../ss_<hash>.1920x1080.jpg, with a ?t= or not
const STEAM_SCREENSHOT =
	/^(https:\/\/[\w.-]+\.steamstatic\.com\/[^?#]*\/ss_[0-9a-f]+)(?:\.\d+x\d+)?(\.jpg)(\?[^#]*)?$/;
const STEAMGRIDDB =
	/^(https:\/\/cdn2\.steamgriddb\.com)\/(grid|hero|logo)\/([0-9a-z]+)\.\w+$/;

/** The address of a picture's small copy, or its own when none is known. */
const smallPicture = (address: string): string => {
	const [, shot, type, query = ""] = STEAM_SCREENSHOT.exec(address) ?? [];
	if (shot) return `${shot}.600x338${type}${query}`;
	const [, site, kind, id] = STEAMGRIDDB.exec(address) ?? [];
	if (kind === "grid") return `${site}/thumb/${id}.jpg`;
	if (kind === "hero") return `${site}/hero_thumb/${id}.jpg`;
	if (kind === "logo") return `${site}/logo_thumb/${id}.png`;
	return address;
};

export { smallPicture };
