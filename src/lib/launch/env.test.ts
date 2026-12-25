import { describe, expect, it } from "vitest";
import { envRows, envText, parseEnv } from "#lib/launch/env.js";

describe("parseEnv", () => {
	it("reads NAME=value lines and skips the rest", () => {
		expect(
			parseEnv(
				[
					"# a comment",
					"",
					"export A=1",
					'B="two words"',
					"C='x'",
					"not a variable",
					"1BAD=x",
					"=empty",
					"D = spaced ",
				].join("\r\n"),
			),
		).toEqual({ A: "1", B: "two words", C: "x", D: "spaced" });
	});

	it("lets a later line win and expands nothing", () => {
		expect(parseEnv("A=1\nA=2\nB=$A")).toEqual({ A: "2", B: "$A" });
	});
});

describe("envRows", () => {
	it("keeps comments and invalid lines as typed", () => {
		const text = '# note\nA=1\nnot a variable\n\nB=" padded "';
		const rows = envRows(text);
		expect(rows).toEqual([
			{ kind: "raw", text: "# note" },
			{ kind: "var", name: "A", value: "1" },
			{ kind: "raw", text: "not a variable" },
			{ kind: "raw", text: "" },
			{ kind: "var", name: "B", value: " padded " },
		]);
		expect(parseEnv(envText(rows))).toEqual(parseEnv(text));
		expect(envText(rows)).toBe('# note\nA=1\nnot a variable\n\nB=" padded "');
	});

	it("leaves out variables without a name", () => {
		expect(
			envText([
				{ kind: "var", name: " ", value: "x" },
				{ kind: "var", name: "C", value: "'q" },
			]),
		).toBe(`C="'q"`);
		expect(envRows(undefined)).toEqual([]);
	});
});
