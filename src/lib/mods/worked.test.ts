import { describe, expect, it } from "vitest";
import { changedMods, usedMods } from "#lib/mods/worked.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

const instance = { version: "1", tasks: [] } as unknown as InstanceDetails;
const mod = (id: string) => ({
	id,
	name: id.toUpperCase(),
	when: "install",
	tasks: [{ type: "download", source: "https", url: `https://x/${id}` }],
});
const app = {
	id: "game",
	name: "Game",
	launch: { executable: "game.exe" },
	instances: [instance],
	mods: [mod("a"), mod("b")],
} as unknown as AppDetails;
const entry = (fields: Partial<LibraryEntry>) =>
	({
		appId: "game",
		instanceId: "1",
		os: "windows",
		installPath: "/g",
		...fields,
	}) as LibraryEntry;
const used = (fields: Partial<LibraryEntry>) =>
	usedMods(app, instance, entry(fields));

describe("the mods a game last worked with", () => {
	it("are those that are on, the user's own included", () => {
		const local = {
			id: "local:1",
			name: "Skin",
			source: { kind: "file" },
			files: [],
			enabled: true,
		} as const;
		expect(
			used({
				mods: { a: true, b: false },
				localMods: [
					{ ...local, files: [] },
					{ ...local, id: "local:2", files: [], enabled: false },
				],
			}),
		).toEqual({ a: { name: "A" }, "local:1": { name: "Skin" } });
	});

	it("name what came, changed and went since", () => {
		const before = used({
			mods: { a: true },
			checksums: { "https:https://x/a:": "one" },
		});
		expect(
			changedMods(
				before,
				used({
					mods: { a: true, b: true },
					checksums: { "https:https://x/a:": "two" },
				}),
			),
		).toEqual({ added: ["B"], updated: ["A"], removed: [] });
		expect(changedMods(before, used({ mods: { b: true } }))).toEqual({
			added: ["B"],
			updated: [],
			removed: ["A"],
		});
	});

	it("say nothing without a change, or when it never worked", () => {
		const now = used({ mods: { a: true } });
		expect(changedMods(undefined, now)).toBeUndefined();
		expect(changedMods(now, now)).toBeUndefined();
		// Verifying forgets the checksums
		const known = used({
			mods: { a: true },
			checksums: { "https:https://x/a:": "one" },
		});
		expect(changedMods(known, now)).toBeUndefined();
	});
});
