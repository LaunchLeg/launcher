import { child, type JsonNode, type JsonPath, stringAt } from "./json.ts";

/**
 * Whether a value belongs to a mod that is downloaded again before every
 * launch ("when": "launch"). Its files may change at any time, so having no
 * checksum is right: a fixed one would fail the launch once they do.
 */
const refreshedAtLaunch = (root: JsonNode, path: JsonPath): boolean => {
	if (path[0] !== "apps" || path[2] !== "mods") return false;
	const app = child(child(root, "apps"), path[1]);
	return stringAt(child(child(app, "mods"), path[3]), "when") === "launch";
};

export { refreshedAtLaunch };
