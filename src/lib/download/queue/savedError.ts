import type { LauncherError } from "#lib/core/errors.js";

/**
 * An error as it is kept across restarts: its key and the names its text
 * has. An address goes without what may be secret in it.
 */
const savedError = ({ key, params }: LauncherError) => {
	const texts = Object.entries(params ?? {}).flatMap(([name, value]) => {
		if (typeof value !== "string" && typeof value !== "number") return [];
		const text = String(value);
		if (!/^[a-z][a-z\d+.-]*:/i.test(text) || !URL.canParse(text))
			return [[name, text]];
		const { origin, pathname } = new URL(text);
		return [[name, origin === "null" ? "" : `${origin}${pathname}`]];
	});
	return {
		key,
		...(texts.length && { params: Object.fromEntries(texts) }),
	};
};

export default savedError;
