import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	ModDetails,
} from "#schema/registry.js";

const invoke = vi.fn();
const brand = { ...__BRAND__, customRegistries: true };
vi.mock("#lib/core/brand.js", () => ({ default: brand }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({}));
vi.mock("@tauri-apps/api/path", () => ({}));

const { agreedAtInstall, agreeToLaunchMods } = await import(
	"#lib/mods/launchConsent.js"
);

const mod = (fields: object = {}, task: object = {}) =>
	({
		id: "ac",
		name: "Anti-cheat",
		when: "launch",
		default: true,
		tasks: [
			{ type: "download", source: "https", url: "https://x.com/f", ...task },
		],
		...fields,
	}) as unknown as ModDetails;
const appWith = (...mods: ModDetails[]) =>
	({ id: "game", name: "Game", mods }) as unknown as AppDetails;
const instance = { version: "1", tasks: [] } as unknown as InstanceDetails;
const entryOf = (fields: Partial<LibraryEntry> = {}) =>
	({ appId: "game", instanceId: "1", ...fields }) as LibraryEntry;

/** The file the server has now */
const serve = (version: string | null) =>
	invoke.mockImplementation(async () => [version]);

const agree = async (
	app: AppDetails,
	entry: LibraryEntry,
	more: Partial<Parameters<typeof agreeToLaunchMods>[0]> = {},
) => {
	const ask = vi.fn(async () => "allow" as "allow" | "without" | undefined);
	const consent = await agreeToLaunchMods({
		app,
		instance,
		entry,
		os: "windows",
		byHand: true,
		offline: false,
		ask,
		...more,
	});
	return { consent, asked: ask.mock.calls.flat(2) as unknown[] };
};
/** The entry once its launch mods were agreed to */
const agreedEntry = async (app: AppDetails, fields = {}) => {
	const entry = entryOf({ agreedMods: {}, ...fields });
	const { consent } = await agree(app, entry);
	return { ...entry, agreedMods: consent?.agreedMods };
};

beforeEach(() => {
	invoke.mockReset();
	brand.customRegistries = true;
	serve('"1"');
});

describe("agreeToLaunchMods", () => {
	it("asks nothing in a brand that takes no other registries", async () => {
		brand.customRegistries = false;
		const added = await agree(appWith(mod()), entryOf());
		expect(added.asked).toEqual([]);
		expect(added.consent?.off).toEqual({});
		expect(added.consent?.agreedMods.ac).toBeDefined();

		const entry = await agreedEntry(appWith(mod()));
		const changed = appWith(mod({}, { url: "https://x.com/new" }));
		const { consent, asked } = await agree(changed, entry);
		expect(asked).toEqual([]);
		expect(consent?.held.size).toBe(0);
		expect(invoke).not.toHaveBeenCalled();

		// Without updates they stay as they are, like anywhere
		const offline = await agree(changed, entry, { offline: true });
		expect(offline.consent?.held).toEqual(new Set(["ac"]));
	});

	it("asks about a mod the registry added, whatever the updates are", async () => {
		for (const byHand of [true, false]) {
			const { asked } = await agree(appWith(mod()), entryOf(), { byHand });
			expect(asked).toEqual([
				{ id: "ac", name: "Anti-cheat", reason: "new", hosts: ["x.com"] },
			]);
		}
	});

	it("asks once", async () => {
		const app = appWith(mod());
		const { asked, consent } = await agree(app, await agreedEntry(app));
		expect(asked).toEqual([]);
		expect(consent?.held.size).toBe(0);
	});

	it("turns a new mod off when the player starts without it", async () => {
		const { consent } = await agree(appWith(mod()), entryOf(), {
			ask: async () => "without",
		});
		expect(consent?.off).toEqual({ ac: false });
		expect([...(consent?.held ?? [])]).toEqual(["ac"]);
		expect(consent?.agreedMods).toEqual({});
	});

	it("launches nothing when the question is closed", async () => {
		const { consent } = await agree(appWith(mod()), entryOf(), {
			ask: async () => undefined,
		});
		expect(consent).toBeUndefined();
	});

	it("knows the mods of an install, and those the player turned on", async () => {
		const app = appWith(mod());
		const agreedMods = await agreedAtInstall(
			app,
			instance,
			undefined,
			"windows",
		);
		for (const entry of [
			entryOf({ agreedMods }),
			entryOf({ agreedMods: {}, mods: { ac: true } }),
		])
			expect((await agree(app, entry)).asked).toEqual([]);
	});

	it("knows a mod that ran already only until agreements are kept", async () => {
		const workedMods = { ac: { name: "Anti-cheat" } };
		const app = appWith(mod());
		expect((await agree(app, entryOf({ workedMods }))).asked).toEqual([]);
		expect(
			(await agree(app, entryOf({ workedMods, agreedMods: {} }))).asked,
		).toHaveLength(1);
	});

	it("asks about changed tasks and files when updates come by hand", async () => {
		const app = appWith(mod());
		const entry = await agreedEntry(app);
		const other = appWith(mod({}, { url: "https://y.com/f" }));
		expect((await agree(other, entry)).asked).toMatchObject([
			{ reason: "changed", hosts: ["y.com"] },
		]);
		serve('"2"');
		expect((await agree(app, entry)).asked).toMatchObject([
			{ reason: "changed" },
		]);
		// Downloading updates by itself brings both
		for (const changed of [app, other]) {
			const { asked, consent } = await agree(changed, entry, { byHand: false });
			expect(asked).toEqual([]);
			expect(consent?.held.size).toBe(0);
		}
	});

	it("leaves a changed mod as it is, and asks again next time", async () => {
		const app = appWith(mod());
		const entry = await agreedEntry(app);
		serve('"2"');
		const { consent } = await agree(app, entry, { ask: async () => "without" });
		expect(consent?.off).toEqual({});
		expect([...(consent?.held ?? [])]).toEqual(["ac"]);
		expect(consent?.agreedMods).toEqual(entry.agreedMods);
	});

	it("asks when a server doesn't say which file it has", async () => {
		const app = appWith(mod());
		serve(null);
		const entry = await agreedEntry(app);
		expect((await agree(app, entry)).asked).toMatchObject([
			{ reason: "changed" },
		]);
	});

	it("takes the registry's word for a file with a checksum", async () => {
		const app = appWith(mod({}, { resolvedChecksum: "a" }));
		const entry = await agreedEntry(app);
		expect((await agree(app, entry)).asked).toEqual([]);
		expect(invoke).not.toHaveBeenCalled();
		const next = appWith(mod({}, { resolvedChecksum: "b" }));
		expect((await agree(next, entry)).asked).toHaveLength(1);
	});

	it("doesn't ask about a version the player picked", async () => {
		const versions = [
			{ id: "1", tasks: [] },
			{ id: "2", tasks: [{ type: "patch", kind: "files", steps: [] }] },
		];
		const app = appWith(mod({ versions }));
		const entry = await agreedEntry(app);
		expect(
			(await agree(app, { ...entry, modVersions: { ac: "2" } })).asked,
		).toEqual([]);
	});

	it("offline asks no server, and holds a changed mod back", async () => {
		const app = appWith(mod());
		const entry = await agreedEntry(app);
		invoke.mockClear();
		const same = await agree(app, entry, { offline: true });
		expect(invoke).not.toHaveBeenCalled();
		expect(same.consent?.held.size).toBe(0);
		// What it was is still compared with once online again
		expect(same.consent?.agreedMods).toEqual(entry.agreedMods);
		const other = appWith(mod({}, { url: "https://y.com/f" }));
		const changed = await agree(other, entry, { offline: true });
		expect(changed.asked).toEqual([]);
		expect([...(changed.consent?.held ?? [])]).toEqual(["ac"]);
	});

	it("asks about an install mod that became a launch mod", async () => {
		const before = appWith(mod({ when: "install" }));
		const after = appWith(mod({}, { url: "https://y.com/f" }));
		// One the registry turned on was never agreed to
		const byDefault = await agreedEntry(before);
		expect((await agree(after, byDefault)).asked).toMatchObject([
			{ reason: "new" },
		]);
		const turnedOn = await agreedEntry(before, { mods: { ac: true } });
		expect((await agree(after, turnedOn)).asked).toMatchObject([
			{ reason: "changed" },
		]);
	});
});
