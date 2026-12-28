// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import registry from "../../../../../../../../docs/examples/mods-test-registry.json";

const { fetch } = vi.hoisted(() => ({
	fetch: vi.fn<(url: string) => Promise<Response>>(),
}));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch }));

const DIR = "C:\\Games\\modstest.game\\main";
const ENTRY = "C:\\Config\\library\\modstest.game\\main.json";

const withSources = (modSources: unknown[], runsAs?: number) => ({
	...registry,
	apps: registry.apps.map((app) => ({
		...app,
		modSources,
		launch: { ...app.launch, steam: { appId: runsAs } },
	})),
});

const listed = (namespace: string, name: string) => ({
	namespace,
	name,
	description: `About ${name}`,
	icon_url: null,
	download_count: 1200,
});
const release = (version_number: string, dependencies: string[] = []) => ({
	latest: { version_number, dependencies },
});

// What the sites answer, by a part of the address
const ANSWERS: Record<string, unknown> = {
	"/listing/test-game/": {
		next: null,
		results: [listed("Ann", "Big_Mod"), listed("Bob", "Other")],
	},
	"/package/Ann/Big_Mod/": release("1.2.0", [
		"BepInEx-BepInExPack-5.4.2100",
		"Lib-Core-1.0.0",
	]),
	"/package/Lib/Core/": release("2.0.0", ["BepInEx-BepInExPack-5.4.2100"]),
	"/package/BepInEx/BepInExPack/": release("5.4.2100"),
	"/schema/dev/latest/": {
		games: {
			"test-game": {
				r2modman: [
					{
						distributions: [{ platform: "steam", identifier: "1234" }],
						packageLoader: "bepinex",
						installRules: [
							{
								route: "BepInEx/plugins",
								defaultFileExtensions: [".dll"],
								trackingMethod: "subdir",
								isDefaultLocation: true,
								subRoutes: [],
							},
						],
					},
				],
			},
		},
		modloaderPackages: [
			{ packageId: "BepInEx-BepInExPack", rootFolder: "BepInExPack" },
		],
	},
	"/community/test-game/filters/": {
		package_categories: [{ id: "686", name: "Suits" }],
	},
	"/cyberstorm/package/Ann/Big_Mod/versions/": [
		{ version_number: "1.0.0", datetime_created: "2026-01-02T00:00:00Z" },
		{ version_number: "1.2.0", datetime_created: "2026-05-02T00:00:00Z" },
	],
	"/listing/test-game/Ann/Big_Mod/": { size: 2048 },
	"/Ann/Big_Mod/1.2.0/readme/": {
		markdown: "# Bigger\n\nMakes it **big**.",
	},
	"/Mod/Index": {
		_aMetadata: { _bIsComplete: true },
		_aRecords: [
			{ _idRow: 7, _sName: "Skin", _aSubmitter: { _sName: "Cid" } },
			{ _idRow: 8, _sName: "Hidden", _sInitialVisibility: "warn" },
		],
	},
	"/Mod/7": {
		_sName: "Skin",
		_aFiles: [
			{
				_idRow: 71,
				_sFile: "red.zip",
				_sDownloadUrl: "https://gamebanana.com/dl/71",
			},
			{
				_idRow: 72,
				_sFile: "blue.pak",
				_sDownloadUrl: "https://gamebanana.com/dl/72",
			},
		],
	},
};

const openMods = async (
	modSources: unknown[],
	localMods: Partial<LocalMod>[] = [],
	runsAs?: number,
) => {
	const app = await renderApp(
		"/apps/modstest.game/instances/main/settings/mods",
		{
			registry: withSources(modSources, runsAs),
			files: {
				[ENTRY]: {
					appId: "modstest.game",
					instanceId: "main",
					appName: "Mods test game",
					os: "windows",
					installPath: DIR,
					status: "installed",
					mods: { "client-a": true, update: true },
					localMods,
				},
				[`${DIR}\\ClientA.exe`]: "",
				[`${DIR}\\ClientB.exe`]: "",
			},
			commands: {
				local_mod_dir: ({ localId }) => `C:\\Kept\\${localId}`,
				list_local_mod: () => ["Mod.dll"],
				install_local_mod: ({ placed }) =>
					(placed as { to: string }[] | null)?.map(({ to }) => to) ?? [
						"Mod.dll",
					],
			},
		},
	);
	await app.screen.findByText(/ of 6 enabled/);
	return {
		...app,
		saved: () =>
			(app.backend.files.json<LibraryEntry>(ENTRY)?.localMods ??
				[]) as LocalMod[],
	};
};

beforeEach(() => {
	fetch.mockImplementation(async (url) => {
		// The longest part that fits, so a mod's own page isn't the list
		const found = Object.entries(ANSWERS)
			.filter(([part]) => url.includes(part))
			.sort(([a], [b]) => b.length - a.length)[0];
		return found
			? new Response(JSON.stringify(found[1]))
			: new Response("", { status: 404 });
	});
	vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});

/** Opens the sites' mods, from the Add mod menu. */
const browse = async ({
	screen,
	user,
}: Pick<Awaited<ReturnType<typeof openMods>>, "screen" | "user">) => {
	await user.click(await screen.findByRole("button", { name: "Add mod" }));
	await user.click(
		await screen.findByRole("menuitem", { name: "Browse mods" }),
	);
};

const THUNDERSTORE = { type: "thunderstore", community: "test-game" };

test("adds a mod with what it needs, on once applied", async () => {
	const page = await openMods([THUNDERSTORE, { type: "newer-site", x: 1 }]);
	const { screen, user, backend } = page;
	await browse(page);
	const dialog = await screen.findByRole("dialog", { name: "Browse mods" });
	await user.click(
		await within(dialog).findByRole("button", { name: "Add Big Mod" }),
	);
	await waitFor(() =>
		expect(screen.getByText("3 changes not applied yet")).toBeTruthy(),
	);
	expect(page.saved().map((mod) => mod.name)).toEqual([
		"BepInExPack",
		"Core",
		"Big Mod",
	]);
	expect(backend.callsOf("download_file").map(({ url }) => url)).toContain(
		"https://thunderstore.io/package/download/Lib/Core/2.0.0/",
	);
	expect(within(dialog).getByRole("button", { name: "Added" })).toBeTruthy();

	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(page.saved().every((mod) => mod.enabled)).toBe(true),
	);
	expect(page.saved()[2].files).toEqual([
		"BepInEx/plugins/Ann-Big_Mod/Mod.dll",
	]);
});

test("shows a mod with what it needs before adding it", async () => {
	const page = await openMods([THUNDERSTORE]);
	const { screen, user } = page;
	await browse(page);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Browse mods" }),
	);
	await user.click(
		await dialog.findByRole("button", { name: "Show details of Big Mod" }),
	);
	expect(await dialog.findByText("Bigger")).toBeTruthy();
	expect(await dialog.findByText("Also adds 2 mods it needs")).toBeTruthy();
	expect(dialog.getByText(/2 KB|2\.0 KB|2\.00 KB/)).toBeTruthy();
	await user.click(dialog.getByRole("tab", { name: /^Needs/ }));
	expect(dialog.getByText("BepInExPack")).toBeTruthy();
	await user.click(dialog.getByRole("tab", { name: "Versions" }));
	expect(dialog.getByText("1.0.0")).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Add" }));
	await waitFor(() => expect(page.saved()).toHaveLength(3));
	await user.click(dialog.getByRole("button", { name: "Back" }));
	expect(dialog.getByRole("button", { name: "Added" })).toBeTruthy();
});

test("sorts and narrows the list", async () => {
	const page = await openMods([THUNDERSTORE]);
	const { screen, user } = page;
	await browse(page);
	const last = () =>
		new URL(
			fetch.mock.calls
				.map(([url]) => url)
				.filter((url) => url.includes("/listing/"))
				.at(-1) ?? "",
		).searchParams;
	await screen.findByText("Big Mod");
	expect(last().get("ordering")).toBe("most-downloaded");
	await user.click(screen.getByRole("combobox", { name: "Sort mods" }));
	await user.click(await screen.findByRole("option", { name: "Newest" }));
	await waitFor(() => expect(last().get("ordering")).toBe("newest"));
	await user.click(await screen.findByRole("combobox", { name: "Category" }));
	await user.click(await screen.findByRole("option", { name: "Suits" }));
	await waitFor(() => expect(last().get("included_categories")).toBe("686"));
});

test("leaves out what the game brings itself", async () => {
	const page = await openMods([
		{ ...THUNDERSTORE, bundled: ["BepInEx-BepInExPack"] },
	]);
	const { screen, user } = page;
	await browse(page);
	await user.click(await screen.findByRole("button", { name: "Add Big Mod" }));
	await waitFor(() =>
		expect(page.saved().map((mod) => mod.name)).toEqual(["Core", "Big Mod"]),
	);
});

test("puts an update in the place of a mod that is on", async () => {
	const page = await openMods(
		[THUNDERSTORE],
		[
			{
				id: "local:old",
				name: "Core",
				source: { kind: "url", url: "https://thunderstore.io/old" },
				origin: { site: "thunderstore", id: "Lib-Core", version: "1.0.0" },
				enabled: true,
				files: ["BepInEx/plugins/Lib-Core/Mod.dll"],
			},
			{
				id: "local:pack",
				name: "BepInExPack",
				source: { kind: "url", url: "https://thunderstore.io/pack" },
				origin: {
					site: "thunderstore",
					id: "BepInEx-BepInExPack",
					version: "5.4.2100",
				},
				enabled: false,
				files: [],
			},
		],
	);
	const { screen, user, backend } = page;
	await screen.findByRole("button", { name: "Update Core to 2.0.0" });
	// The filter leaves only what has an update
	expect(screen.getByRole("switch", { name: "Use BepInExPack" })).toBeTruthy();
	await user.click(screen.getByRole("combobox", { name: "Show" }));
	await user.click(await screen.findByRole("option", { name: "Updates (1)" }));
	expect(screen.queryByRole("switch", { name: "Use BepInExPack" })).toBeNull();
	expect(screen.queryByRole("switch", { name: "Use Tweaks" })).toBeNull();
	await user.click(
		screen.getByRole("button", { name: "Update Core to 2.0.0" }),
	);
	await waitFor(() =>
		expect(page.saved()[0]).toMatchObject({
			name: "Core",
			enabled: true,
			origin: { version: "2.0.0" },
		}),
	);
	expect(page.saved()).toHaveLength(2);
	expect(backend.callsOf("remove_mod_files")[0].modId).toBe("local:old");
	await waitFor(() =>
		expect(backend.callsOf("delete_local_mod").map((c) => c.localId)).toEqual([
			"local:old",
		]),
	);
	expect(screen.queryByRole("button", { name: /^Update Core/ })).toBeNull();
});

test("finds the game on Thunderstore by its Steam app", async () => {
	const page = await openMods([{ type: "thunderstore" }], [], 1234);
	const { screen } = page;
	await browse(page);
	expect(await screen.findByText("Big Mod")).toBeTruthy();
});

test("goes by the Steam app the registry names for a game run as Spacewar", async () => {
	const page = await openMods(
		[{ type: "thunderstore", steamAppId: 1234 }],
		[],
		480,
	);
	const { screen } = page;
	await browse(page);
	expect(await screen.findByText("Big Mod")).toBeTruthy();
});

test("never takes Spacewar for the game", async () => {
	const { screen, user } = await openMods([{ type: "thunderstore" }], [], 480);
	expect(fetch).not.toHaveBeenCalled();
	// With no site to browse, it opens the form right away
	await user.click(await screen.findByRole("button", { name: "Add mod" }));
	expect(
		await screen.findByRole("dialog", { name: "Add a custom mod" }),
	).toBeTruthy();
	expect(screen.queryByRole("menuitem")).toBeNull();
});

test("asks which file when a mod has several", async () => {
	const page = await openMods([
		{ type: "gamebanana", game: 1, folder: "mods" },
	]);
	const { screen, user, backend } = page;
	await browse(page);
	await user.click(await screen.findByRole("button", { name: "Add Skin" }));
	expect(screen.queryByText("Hidden")).toBeNull();
	await user.click(await screen.findByRole("button", { name: /blue\.pak/ }));
	await waitFor(() => expect(page.saved()).toHaveLength(1));
	expect(page.saved()[0]).toMatchObject({
		target: "mods",
		source: { file: "blue.pak" },
		origin: { id: "7", version: "72" },
	});
	await waitFor(() =>
		expect(backend.callsOf("download_file")[0].path).toBe("blue.pak"),
	);
});

test("says so when a site can't be read, and has none without sources", async () => {
	fetch.mockResolvedValue(new Response("", { status: 500 }));
	const page = await openMods([THUNDERSTORE]);
	await browse(page);
	expect(
		await page.screen.findByText(/^Thunderstore could not be read/),
	).toBeTruthy();
	page.unmount?.();
});
