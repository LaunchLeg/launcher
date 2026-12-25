import { createTranslator } from "use-intl/core";
import { describe, expect, it, vi } from "vitest";
import { COMMANDS } from "#lib/core/commands.js";
import {
	AVAILABLE_LANGUAGES,
	changeLanguage,
	errorMessage,
	getTranslations,
	loadTexts,
	subscribeTranslations,
	translate,
	withFallback,
} from "#lib/core/i18n.js";
import project from "../../../project.inlang/settings.json";
import en from "../../locales/en.json";

/** Every text of a language by its key, like "library.played". */
const flat = (texts: object, prefix = ""): [string, string][] =>
	Object.entries(texts).flatMap(([name, value]): [string, string][] =>
		typeof value === "string"
			? [[prefix + name, value]]
			: flat(value, `${prefix}${name}.`),
	);

// The placeholders of a text, with the ones a plural counts by
const placeholders = (text: string) =>
	[...text.matchAll(/\{\s*(\w+)\s*(?:\}|, *(?:plural|select))/g)].map(
		(match) => match[1],
	);

const english = new Map(flat(en));

const rustSources = import.meta.glob<string>("../../../src-tauri/src/**/*.rs", {
	query: "?raw",
	import: "default",
	eager: true,
});

describe("locale files", () => {
	it("are the languages Fink offers for translating", () => {
		expect([...project.locales].sort()).toEqual(
			[...AVAILABLE_LANGUAGES].sort(),
		);
	});

	it.each(AVAILABLE_LANGUAGES)(
		"%s has only texts the app can show",
		async (language) => {
			const texts = await loadTexts(language);
			const problems = new Set<string>();
			let checked = "";
			const t = createTranslator<Record<string, unknown>>({
				locale: language,
				messages: texts as Record<string, unknown>,
				onError: (error) => problems.add(`${checked}: ${error.message}`),
			}) as (key: string, values: Record<string, number>) => string;
			for (const [key] of flat(texts)) {
				const original = english.get(key);
				if (original === undefined) {
					problems.add(`${key} is not in en.json`);
					continue;
				}
				// Only the values the app gives the English text: another one fails
				checked = key;
				const names = placeholders(original);
				for (const count of [0, 1, 3, 5])
					t(key, Object.fromEntries(names.map((name) => [name, count])));
			}
			expect([...problems]).toEqual([]);
		},
	);
});

describe("withFallback", () => {
	it("takes the English text for one that is missing or empty", () => {
		expect(
			withFallback(
				{ a: "A pl", empty: "", group: { one: "1 pl" }, extra: "x" },
				{
					a: "A",
					b: "B",
					empty: "E",
					group: { one: "1", two: "2" },
					gone: { c: "C" },
					nowhere: "",
				},
			),
		).toEqual({
			a: "A pl",
			b: "B",
			empty: "E",
			group: { one: "1 pl", two: "2" },
			gone: { c: "C" },
		});
	});
});

describe("changeLanguage", () => {
	it("switches what translate gives, and tells who listens", async () => {
		let told = 0;
		const stop = subscribeTranslations(() => told++);
		expect(translate("browse.registries", { count: 1 })).toBe("1 registry");
		await changeLanguage("pl");
		expect(getTranslations().language).toBe("pl");
		expect(translate("browse.registries", { count: 3 })).toBe("3 rejestry");
		await changeLanguage("pl");
		expect(told).toBe(1);
		await changeLanguage("en");
		stop();
	});
});

// TypeScript can't check these keys: they are put together or come from Rust
describe("backend errors", () => {
	it("have a text for every command that fails without a key", () => {
		// No placeholders: such an error brings no values
		const wrong = COMMANDS.map((name) => `errors.${name}.failed`).filter(
			(key) => !english.get(key) || placeholders(english.get(key) ?? "").length,
		);
		expect(wrong).toEqual([]);
	});

	it("have a text for every key in the Rust code", () => {
		const keys = Object.values(rustSources).flatMap((source) =>
			[
				...source
					// Without its unit tests, which use made-up keys
					.split(/#\[cfg\(test\)\]\r?\nmod \w+ \{/)[0]
					.matchAll(/"(errors\.[a-z0-9_]+(?:\.[a-z0-9_]+)*)"/g),
			].map((match) => match[1]),
		);
		expect(keys.length).toBeGreaterThan(100);
		expect(keys.filter((key) => !english.get(key))).toEqual([]);
	});
});

describe("errorMessage", () => {
	it("fills in what the error brought, whatever its type", () => {
		expect(
			errorMessage(translate, "errors.registry.file_missing", {
				path: "C:/a.json",
				extra: null,
			}),
		).toContain("C:/a.json");
		expect(
			errorMessage(translate, "errors.script.failed", { code: ["7"] }),
		).toContain("7");
	});

	it("shows the key of an error without a text", () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(errorMessage(translate, "errors.no_such.key")).toBe(
			"errors.no_such.key",
		);
		logged.mockRestore();
	});
});
