/*
 * Environment variables for a launched game. The user writes theirs as text,
 * one `NAME=value` per line, kept as typed and read when the game is launched,
 * so a line that is not valid never loses the rest of the text. A registry
 * lists them as data, per system.
 */

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Whether a variable name can be set. */
const isEnvName = (name: string) => NAME.test(name);

/** The value without one pair of quotes around it. */
const unquote = (value: string): string => {
	const first = value[0];
	return value.length >= 2 &&
		(first === '"' || first === "'") &&
		value.endsWith(first)
		? value.slice(1, -1)
		: value;
};

/**
 * Variables from text. Blank lines, `#` comments and lines that are not
 * `NAME=value` are skipped; a leading `export` is allowed; a later line
 * replaces an earlier one of the same name. Values are used exactly as
 * written: nothing like `$VAR` is expanded.
 */
const parseEnv = (text: string | undefined): Record<string, string> => {
	const env: Record<string, string> = {};
	for (const raw of (text ?? "").split(/\r?\n/)) {
		const line = raw.trim().replace(/^export\s+/, "");
		if (!line || line.startsWith("#")) continue;
		const at = line.indexOf("=");
		if (at < 1) continue;
		const name = line.slice(0, at).trim();
		if (!NAME.test(name)) continue;
		env[name] = unquote(line.slice(at + 1).trim());
	}
	return env;
};

/** One line of the user's text, as the row editor shows it. */
type EnvRow =
	| { kind: "var"; name: string; value: string }
	// A comment, blank or invalid line, kept as typed
	| { kind: "raw"; text: string };

/**
 * The text as rows: `NAME=value` lines become variables (their value without
 * quotes), every other line stays as typed, so envText gives the text back
 * without losing anything the launcher would read.
 */
const envRows = (text: string | undefined): EnvRow[] => {
	if (!text) return [];
	return text.split(/\r?\n/).map((raw): EnvRow => {
		const line = raw.trim().replace(/^export\s+/, "");
		const at = line.indexOf("=");
		const name = at < 1 ? "" : line.slice(0, at).trim();
		if (line.startsWith("#") || !NAME.test(name))
			return { kind: "raw", text: raw };
		return { kind: "var", name, value: unquote(line.slice(at + 1).trim()) };
	});
};

/** A value as it is written back: quoted when spaces at its ends would go. */
const writeValue = (value: string) =>
	value !== value.trim() || /^["']/.test(value) ? `"${value}"` : value;

/** Rows back as text, one per line; variables without a name are left out. */
const envText = (rows: EnvRow[]): string =>
	rows
		.flatMap((row) =>
			row.kind === "raw"
				? [row.text]
				: row.name.trim()
					? [`${row.name.trim()}=${writeValue(row.value)}`]
					: [],
		)
		.join("\n");

/** What a registry's value uses for the instance's directory. */
const INSTALL_DIR = "{installDir}";

export type { EnvRow };
export { envRows, envText, INSTALL_DIR, isEnvName, parseEnv };
