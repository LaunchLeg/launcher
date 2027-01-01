/**
 * The launcher's links, `<scheme>://` where the scheme is BRAND_SCHEME
 * (`launchleg://` by default). Anything a link can do is listed here; a link of any
 * other shape does nothing. Kept free of imports so it can be tested alone (the
 * scheme comes from the build-time __BRAND__ constant).
 *
 *   <scheme>://apps                                         the app list
 *   <scheme>://apps/{app}                                   an app
 *   <scheme>://apps/{app}/instances/{instance}              an instance
 *       both with ?registry={https address}: the registry to offer to someone
 *       who has none with that game
 *   <scheme>://apps/{app}/instances/{instance}/settings     its settings
 *   <scheme>://apps/{app}/instances/{instance}/settings/{section}
 *       section: instance, mods, app, launcher or downloads
 *   <scheme>://apps/{app}/instances/{instance}/mods         its mods
 *   <scheme>://apps/{app}/instances/{instance}/mods/{mod}   one mod's details
 *   <scheme>://apps/{app}/instances/{instance}/launch?args={parameters}
 *       starts it, with extra startup parameters when given
 *   <scheme>://registries/add?url={https address}           adds a registry
 *   <scheme>://cloud/connect?code={code}&state={state}      ends connecting to a
 *       cloud, only while the launcher waits for it (src-tauri/src/cloud)
 */

const SETTINGS_SECTIONS = [
	"instance",
	"mods",
	"app",
	"launcher",
	"downloads",
	"storage",
] as const;
type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

type DeepLink =
	| { kind: "apps" }
	| { kind: "app"; appId: string; registry?: string }
	| { kind: "instance"; appId: string; instanceId: string; registry?: string }
	| {
			kind: "settings";
			appId: string;
			instanceId: string;
			section: SettingsSection;
			// Opens this mod's details on the mods section
			modId?: string;
	  }
	| { kind: "launch"; appId: string; instanceId: string; args: string[] }
	| { kind: "addRegistry"; url: string }
	| { kind: "connectCloud"; code: string; state: string };

// Why a link was refused; also the end of its error's translation key
type DeepLinkProblem = "invalid" | "unsafe_args" | "unsafe_url";

type ParsedLink =
	| { ok: true; link: DeepLink }
	| { ok: false; problem: DeepLinkProblem };

// Extra startup parameters a link may pass. On Windows the game is started
// through `cmd`, so anything it treats specially (& | < > ^ % ! and quotes)
// is refused, not stripped: the user sees exactly what will run.
const SAFE_ARGS = /^[A-Za-z0-9 +\-_.,:/=@]*$/;
// `//server/share` is a folder on another computer, which a game told to open
// it would sign in to. Two slashes are only for a web address.
const WEB_ADDRESS = /(?:^|[=,@])(?!file:)[a-z][a-z0-9+.]*:$/i;
const MAX_ARGS_LENGTH = 512;
const MAX_URL_LENGTH = 2048;
// What a cloud server gives, and what the launcher gave it
const CLOUD_TOKEN = /^[A-Za-z0-9_-]{16,200}$/;

// Control characters never belong in an id or a parameter
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

const decode = (text: string): string | undefined => {
	try {
		const decoded = decodeURIComponent(text);
		return CONTROL.test(decoded) ? undefined : decoded;
	} catch {
		return undefined;
	}
};

/**
 * The query as written. Not URLSearchParams: that reads `+` as a space, and
 * `+connect` is a startup parameter.
 */
const parseQuery = (query: string): Map<string, string> | undefined => {
	const params = new Map<string, string>();
	for (const pair of query.split("&")) {
		if (!pair) continue;
		const at = pair.indexOf("=");
		const key = decode(at === -1 ? pair : pair.slice(0, at));
		const value = decode(at === -1 ? "" : pair.slice(at + 1));
		if (key === undefined || value === undefined) return undefined;
		params.set(key, value);
	}
	return params;
};

const namesServer = (arg: string): boolean =>
	[...arg.matchAll(/\/\/+/g)].some(
		({ index }) => !WEB_ADDRESS.test(arg.slice(0, index)),
	);

const parseArgs = (text: string): string[] | undefined => {
	if (text.length > MAX_ARGS_LENGTH || !SAFE_ARGS.test(text)) return undefined;
	const args = text.split(" ").filter(Boolean);
	return args.some(namesServer) ? undefined : args;
};

const isHttpsUrl = (url: string): boolean => {
	if (url.length > MAX_URL_LENGTH) return false;
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" && !!parsed.hostname;
	} catch {
		return false;
	}
};

const isSection = (section: string): section is SettingsSection =>
	(SETTINGS_SECTIONS as readonly string[]).includes(section);

/**
 * Reads a link. The scheme is stripped by hand rather than with `new URL`:
 * webviews split custom-scheme URLs into host and path differently.
 */
const parseDeepLink = (raw: string): ParsedLink => {
	const invalid = { ok: false, problem: "invalid" } as const;
	const text = raw.trim();
	const prefix = `${__BRAND__.scheme}:`;
	if (text.slice(0, prefix.length).toLowerCase() !== prefix) return invalid;
	const rest = text.slice(prefix.length).split("#")[0];
	const queryAt = rest.indexOf("?");
	const path = queryAt === -1 ? rest : rest.slice(0, queryAt);
	const query = parseQuery(queryAt === -1 ? "" : rest.slice(queryAt + 1));
	if (!query) return invalid;

	const segments: string[] = [];
	for (const part of path.split("/")) {
		if (!part) continue;
		const segment = decode(part);
		if (segment === undefined || segment === "." || segment === "..")
			return invalid;
		segments.push(segment);
	}
	const [first, ...more] = segments;
	const ok = (link: DeepLink): ParsedLink => ({ ok: true, link });

	if (first === "registries") {
		if (more.length !== 1 || more[0] !== "add") return invalid;
		const url = query.get("url")?.trim() ?? "";
		return isHttpsUrl(url)
			? ok({ kind: "addRegistry", url })
			: { ok: false, problem: "unsafe_url" };
	}

	if (first === "cloud") {
		const code = query.get("code") ?? "";
		const state = query.get("state") ?? "";
		return more.length === 1 &&
			more[0] === "connect" &&
			CLOUD_TOKEN.test(code) &&
			CLOUD_TOKEN.test(state)
			? ok({ kind: "connectCloud", code, state })
			: invalid;
	}

	if (first !== "apps") return invalid;
	const [appId, instances, instanceId, action, target, ...extra] = more;
	if (appId === undefined) return ok({ kind: "apps" });
	const registry = query.get("registry")?.trim();
	const offers = action === undefined && registry !== undefined;
	if (offers && !isHttpsUrl(registry))
		return { ok: false, problem: "unsafe_url" };
	if (instances === undefined) return ok({ kind: "app", appId, registry });
	if (instances !== "instances" || instanceId === undefined) return invalid;
	if (extra.length) return invalid;
	const instance = { appId, instanceId };

	switch (action) {
		case undefined:
			return target === undefined
				? ok({ kind: "instance", ...instance, registry })
				: invalid;
		case "settings":
			if (target === undefined)
				return ok({ kind: "settings", ...instance, section: "instance" });
			return isSection(target)
				? ok({ kind: "settings", ...instance, section: target })
				: invalid;
		case "mods":
			return ok({
				kind: "settings",
				...instance,
				section: "mods",
				modId: target,
			});
		case "launch": {
			if (target !== undefined) return invalid;
			const args = parseArgs(query.get("args") ?? "");
			return args
				? ok({ kind: "launch", ...instance, args })
				: { ok: false, problem: "unsafe_args" };
		}
		default:
			return invalid;
	}
};

const enc = encodeURIComponent;

/** The page a link opens, as a route of this app. */
const routeFor = (link: DeepLink): string | undefined => {
	switch (link.kind) {
		case "apps":
			return "/apps";
		case "app":
			return `/apps/${enc(link.appId)}`;
		case "instance":
		case "launch":
			return `/apps/${enc(link.appId)}/instances/${enc(link.instanceId)}`;
		case "settings":
			return `/apps/${enc(link.appId)}/instances/${enc(link.instanceId)}/settings/${link.section}${
				link.modId ? `?mod=${enc(link.modId)}` : ""
			}`;
		case "connectCloud":
			return "/settings/launcher";
		case "addRegistry":
			return undefined;
	}
};

// Also the characters encodeURIComponent leaves, which a shell reads
// specially: the link is a shortcut's command line argument
const encArg = (text: string) =>
	enc(text).replace(
		/[!'()*]/g,
		(c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
	);

/**
 * The link that starts an instance, as a desktop shortcut runs it
 * (src-tauri/src/system/shortcuts.rs).
 */
const launchLink = (appId: string, instanceId: string): string =>
	`${__BRAND__.scheme}://apps/${encArg(appId)}/instances/${encArg(instanceId)}/launch`;

interface LinkedGame {
	appId: string;
	instanceId?: string;
	// Where someone without the game can get its registry
	registry?: string;
}

/**
 * The link to a game's page, or a version's. With a `page`, a web page that
 * opens the launcher: the link is in its fragment, which its server never sees.
 */
const gameLink = (
	{ appId, instanceId, registry }: LinkedGame,
	page?: string,
): string =>
	[
		page ? `${page}#` : `${__BRAND__.scheme}://`,
		`apps/${encArg(appId)}`,
		instanceId === undefined ? "" : `/instances/${encArg(instanceId)}`,
		registry === undefined ? "" : `?registry=${encArg(registry)}`,
	].join("");

export type {
	DeepLink,
	DeepLinkProblem,
	LinkedGame,
	ParsedLink,
	SettingsSection,
};
export {
	gameLink,
	isHttpsUrl,
	isSection,
	launchLink,
	parseDeepLink,
	routeFor,
	SETTINGS_SECTIONS,
};
