import { appConfigDir, join } from "@tauri-apps/api/path";
import {
	exists,
	readTextFile,
	remove,
	writeTextFile,
} from "@tauri-apps/plugin-fs";
import BRAND from "#lib/core/brand.js";
import { LauncherError, toLauncherError } from "#lib/core/errors.js";
import { getThemeName, setThemeName } from "#lib/settings/preferences.js";

// The user's own theme: a copy of the CSS file they picked, laid over the
// build's theme (VITE_THEME). Deleting the copy brings the build's look back.
const THEME_FILE = await join(await appConfigDir(), "theme.css");

// Room for a few images as data: addresses
const MAX_LENGTH = 5 * 1024 * 1024;

const DATA_URL =
	/\burl\(\s*(?:"data:[^"]*"|'data:[^']*'|data:[^\s"'()]*)\s*\)/gi;
// What makes the page load an address. A backslash can spell any of them.
const LOADS_ADDRESS = /\\|\b(?:url|src|image|image-set)\(/i;

/**
 * Whether a theme may set this property: variables, and the color scheme the
 * web view draws its own controls in. A value that loads something from
 * outside the file is refused: a theme must not tell a server that the
 * launcher is running.
 */
const isThemeProperty = (name: string, value: string): boolean =>
	(name.startsWith("--") || name === "color-scheme") &&
	!LOADS_ADDRESS.test(value.replace(DATA_URL, ""));

/** Keeps the allowed properties of a rule; returns how many there are. */
const cleanStyle = (style: CSSStyleDeclaration): number => {
	const kept = Array.from(style)
		.map((name) => ({
			name,
			value: style.getPropertyValue(name),
			priority: style.getPropertyPriority(name),
		}))
		.filter(({ name, value }) => isThemeProperty(name, value));
	style.cssText = "";
	for (const { name, value, priority } of kept)
		style.setProperty(name, value, priority);
	return kept.length;
};

// What stands directly in a condition nested in a style rule. Older web views
// (WebKitGTK) don't have this class and wrap it in a style rule instead.
const isNestedStyle = (rule: CSSRule): rule is CSSNestedDeclarations =>
	"CSSNestedDeclarations" in globalThis &&
	rule instanceof CSSNestedDeclarations;

/**
 * Keeps style rules, also inside media, container and similar rules, and
 * removes the others (@font-face, @keyframes, ...); returns how many
 * properties are left.
 */
const cleanRules = (parent: CSSStyleSheet | CSSGroupingRule | CSSStyleRule) => {
	let count = 0;
	for (let i = parent.cssRules.length - 1; i >= 0; i--) {
		const rule = parent.cssRules[i];
		if (rule instanceof CSSStyleRule)
			count += cleanStyle(rule.style) + cleanRules(rule);
		else if (rule instanceof CSSGroupingRule) count += cleanRules(rule);
		else if (isNestedStyle(rule)) count += cleanStyle(rule.style);
		else parent.deleteRule(i);
	}
	return count;
};

/** Turns a theme file into a stylesheet; throws when it sets nothing. */
const parseTheme = (css: string): CSSStyleSheet => {
	if (css.length > MAX_LENGTH)
		throw new LauncherError(
			"errors.theme.too_large",
			"The theme file is larger than 5 MB.",
		);
	const sheet = new CSSStyleSheet();
	// Leaves out @import by itself
	sheet.replaceSync(css);
	if (!cleanRules(sheet))
		throw new LauncherError(
			"errors.theme.empty",
			"The theme file sets no variables.",
		);
	return sheet;
};

let applied: CSSStyleSheet | undefined;

// Adopted sheets come after the page's own, so the user's theme wins over the
// build's
const applyTheme = (sheet: CSSStyleSheet | undefined) => {
	const others = document.adoptedStyleSheets.filter((s) => s !== applied);
	document.adoptedStyleSheets = sheet ? [...others, sheet] : others;
	applied = sheet;
};

/**
 * Applies the user's theme, when there is one and the brand allows it
 * (BRAND_CUSTOM_THEME); called before the first render.
 */
const loadTheme = async () => {
	if (BRAND.customTheme && (await exists(THEME_FILE)))
		applyTheme(parseTheme(await readTextFile(THEME_FILE)));
};

/** The name of the user's theme; undefined without one. */
const getTheme = async (): Promise<string | undefined> =>
	(await exists(THEME_FILE))
		? ((await getThemeName()) ?? "theme.css")
		: undefined;

/**
 * Copies a theme file the user picked and applies it at once; returns its
 * name. A file that can't be used leaves the theme as it was.
 */
const installTheme = async (path: string): Promise<string> => {
	try {
		const css = await readTextFile(path);
		const sheet = parseTheme(css);
		const name = path.split(/[\\/]/).pop() || "theme.css";
		await writeTextFile(THEME_FILE, css);
		applyTheme(sheet);
		await setThemeName(name);
		return name;
	} catch (err) {
		throw toLauncherError(err, "errors.theme.install_failed");
	}
};

/** Goes back to the build's theme. */
const removeTheme = async () => {
	try {
		if (await exists(THEME_FILE)) await remove(THEME_FILE);
		applyTheme(undefined);
		await setThemeName(undefined);
	} catch (err) {
		throw toLauncherError(err, "errors.theme.remove_failed");
	}
};

export { getTheme, installTheme, isThemeProperty, loadTheme, removeTheme };
