// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import type { LibraryEntry } from "#schema/library.js";
import registry from "../../../../../../../../docs/examples/mods-test-registry.json";

const DIR = "C:\\Games\\modstest.game\\main";
const ENTRY = "C:\\Config\\library\\modstest.game\\main.json";
// What the registry turns on by default
const DEFAULTS = { "client-a": true, update: true };

const customMod = (enabled: boolean) => ({
	id: "local:skin",
	name: "My skin",
	source: { kind: "folder", name: "skin" },
	enabled,
	files: enabled ? ["skins/mine.png"] : [],
});

/** The Mods section of an installed game with these mods on. */
const openMods = async (
	entry: Partial<Record<keyof LibraryEntry, unknown>> = {},
	{
		search = "",
		files,
		...options
	}: BackendOptions & {
		search?: string;
	} = {},
) => {
	const app = await renderApp(
		`/apps/modstest.game/instances/main/settings/mods${search}`,
		{
			registry,
			files: {
				[ENTRY]: {
					appId: "modstest.game",
					instanceId: "main",
					appName: "Mods test game",
					instanceName: "Main",
					os: "windows",
					installPath: DIR,
					status: "installed",
					mods: DEFAULTS,
					...entry,
				},
				[`${DIR}\\ClientA.exe`]: "",
				[`${DIR}\\ClientB.exe`]: "",
				...files,
			},
			...options,
		},
	);
	const { screen, user, backend } = app;
	await screen.findByText(/ of 6 enabled/);

	const toggle = (name: string) =>
		screen.getByRole("switch", { name: `Use ${name}` });
	const isOn = (name: string) =>
		toggle(name).getAttribute("aria-checked") === "true";
	return {
		...app,
		toggle,
		isOn,
		saved: () => backend.files.json<LibraryEntry>(ENTRY),
		click: (name: string | RegExp) =>
			user.click(screen.getByRole("button", { name })),
		/** Picks from the menu of what acts on all of the mods. */
		more: async (name: string) => {
			await user.click(screen.getByRole("button", { name: "More for mods" }));
			await user.click(await screen.findByRole("menuitem", { name }));
		},
		show: async (name: string) => {
			await user.click(screen.getByRole("combobox", { name: "Show" }));
			await user.click(await screen.findByRole("option", { name }));
		},
		apply: () =>
			user.click(screen.getByRole("button", { name: "Apply changes" })),
		/** Until the draft is empty and the changes are being made no more. */
		applied: () =>
			waitFor(() =>
				expect(screen.queryByText(/not applied yet|^Applying$/)).toBeNull(),
			),
		dialog: (name: string) => screen.findByRole("dialog", { name }),
		pick: async (field: HTMLElement, option: string) => {
			const list = field.parentElement as HTMLElement;
			await user.click(within(list).getByRole("option", { name: option }));
		},
		/** What the backend was told to do to the game's folder, in order. */
		work: () =>
			backend.calls.flatMap(({ command, args }) => {
				switch (command) {
					case "undo_patches":
						return [`undo ${args.patch}`];
					case "remove_mod_files":
						return [`remove ${args.modId}`];
					case "update_mod_files": {
						const { type, mods } = args.change as {
							type: string;
							mods?: string[];
						};
						return [`${type} ${mods?.join(" ")}`];
					}
					case "download_file":
						return [`download ${args.path}`];
					case "begin_patch":
						return [`patch ${args.patch}`];
					case "install_local_mod":
						return [`install ${args.localId}`];
					default:
						return [];
				}
			}),
	};
};

/** An answer the test gives when it wants to. */
const later = () => {
	let answer = () => {};
	const promise = new Promise<null>((resolve) => {
		answer = () => resolve(null);
	});
	return { promise, answer };
};

beforeEach(() => {
	// Releases aren't looked up: the backend stand-in has none
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("turning mods on", () => {
	test("downloads the mod, which is on once its files are there", async () => {
		const file = later();
		const page = await openMods(
			{},
			{ commands: { download_file: () => file.promise } },
		);
		const { screen, user, backend } = page;
		await user.click(page.toggle("Tweaks"));
		expect(page.isOn("Tweaks")).toBe(true);
		expect(screen.getByText("Turns on when you apply")).toBeTruthy();
		expect(screen.getByText("1 change not applied yet")).toBeTruthy();
		expect(page.work()).toEqual([]);

		await page.apply();
		await screen.findByText("Downloading");
		expect(page.work()).toEqual([
			// What is in the folder already isn't the mod's
			"start tweaks",
			"download tweaks/v2.txt",
		]);
		expect(page.saved()?.mods).toEqual(DEFAULTS);

		file.answer();
		await waitFor(() =>
			expect(page.saved()?.mods).toEqual({ ...DEFAULTS, tweaks: true }),
		);
		expect(page.isOn("Tweaks")).toBe(true);
		expect(screen.getByText("3 of 6 enabled")).toBeTruthy();
		expect(backend.callsOf("download_file")[0]).toMatchObject({
			dir: DIR,
			url: expect.stringContaining("Rust.gitignore"),
		});
	});

	test("stays off when its download fails", async () => {
		const page = await openMods(
			{},
			{
				commands: {
					download_file: () => {
						throw { key: "errors.download.failed", values: {} };
					},
				},
			},
		);
		await page.user.click(page.toggle("Tweaks"));
		await page.apply();
		await waitFor(() => expect(page.isOn("Tweaks")).toBe(false));
		expect(page.saved()?.mods?.tweaks).not.toBe(true);
	});

	test("brings the mods it needs, at the version it needs", async () => {
		const page = await openMods({ modVersions: { tweaks: "1" } });
		await page.user.click(page.toggle("Tweaks HUD"));
		expect(page.isOn("Tweaks")).toBe(true);
		expect(page.screen.getByText("3 changes not applied yet")).toBeTruthy();
		await page.apply();
		await waitFor(() =>
			expect(page.saved()?.mods).toEqual({
				...DEFAULTS,
				tweaks: true,
				"tweaks-hud": true,
			}),
		);
		expect(page.saved()?.modVersions).toEqual({ tweaks: "2" });
		const downloads = page.work().filter((call) => call.startsWith("download"));
		expect(downloads).toEqual([
			"download tweaks/v2.txt",
			"download tweaks-hud/hud.txt",
		]);
	});

	test("only records the choice when the game isn't on disk", async () => {
		const page = await openMods({ installPath: "C:\\Games\\elsewhere" });
		await page.user.click(page.toggle("Tweaks"));
		await page.apply();
		await page.applied();
		expect(page.saved()?.mods).toEqual({ ...DEFAULTS, tweaks: true });
		expect(page.work()).toEqual([]);
	});

	test("waits in the draft while the game runs", async () => {
		const page = await openMods();
		await page.user.click(page.toggle("Tweaks"));
		page.backend.on("running_games", () => ["modstest.game/main"]);
		await page.apply();
		await waitFor(() =>
			expect(page.backend.callsOf("plugin:dialog|message")).toHaveLength(1),
		);
		expect(page.screen.getByText("1 change not applied yet")).toBeTruthy();
		expect(page.work()).toEqual([]);
	});

	test("forgets the draft when it is discarded", async () => {
		const page = await openMods();
		await page.user.click(page.toggle("Tweaks"));
		await page.click("Discard");
		expect(page.isOn("Tweaks")).toBe(false);
		expect(page.screen.queryByText(/not applied yet/)).toBeNull();
	});
});

describe("turning mods off", () => {
	const mods = { ...DEFAULTS, tweaks: true, "tweaks-hud": true };

	test("undoes its patches before its files go, the mods that need it first", async () => {
		const page = await openMods({ mods, modVersions: { tweaks: "2" } });
		await page.user.click(page.toggle("Tweaks"));
		expect(page.isOn("Tweaks HUD")).toBe(false);
		await page.apply();
		await page.applied();
		await waitFor(() =>
			expect(page.work()).toEqual([
				"undo mod:tweaks-hud",
				"remove tweaks-hud",
				"undo mod:tweaks",
				"remove tweaks",
				// Its cleanup, with its files gone
				"patch mod:tweaks:off",
			]),
		);
		expect(page.saved()?.mods).toEqual({
			...DEFAULTS,
			tweaks: false,
			"tweaks-hud": false,
		});
		// Mods still on keep what they have too; one that went counts no more
		const [hud, tweaks] = page.backend
			.callsOf("remove_mod_files")
			.map((args) => args.options);
		expect(hud).toMatchObject({
			patterns: ["tweaks-hud/"],
			enabled: expect.arrayContaining(["client-a", "tweaks", "update"]),
		});
		expect(tweaks).toMatchObject({
			patterns: ["tweaks/"],
			enabled: expect.not.arrayContaining(["tweaks-hud"]),
		});
	});

	test("a mod whose files can't go stays on and in the draft, and is tried again", async () => {
		const page = await openMods({ mods });
		page.backend.on("remove_mod_files", () => {
			throw { key: "errors.remove_mod_files.failed", values: {} };
		});
		await page.user.click(page.toggle("Tweaks"));
		await page.apply();
		await waitFor(() =>
			expect(page.backend.callsOf("plugin:dialog|message")).toHaveLength(1),
		);
		// The mod it needs isn't touched while it is there
		expect(page.work()).toEqual(["undo mod:tweaks-hud", "remove tweaks-hud"]);
		expect(page.saved()?.mods).toEqual(mods);
		expect(page.isOn("Tweaks")).toBe(false);
		expect(page.isOn("Tweaks HUD")).toBe(false);
		await page.screen.findByText("2 changes not applied yet");

		page.backend.on("remove_mod_files", () => ({
			removed: 1,
			replaced: [],
			changed: [],
		}));
		page.backend.calls.length = 0;
		await waitFor(() => page.screen.getByText("Apply changes"));
		await page.apply();
		await page.applied();
		expect(page.work().slice(0, 4)).toEqual([
			"undo mod:tweaks-hud",
			"remove tweaks-hud",
			"undo mod:tweaks",
			"remove tweaks",
		]);
		expect(page.saved()?.mods).toMatchObject({
			tweaks: false,
			"tweaks-hud": false,
		});
	});

	test("lists the files that stayed, and verifies them", async () => {
		const page = await openMods({ mods });
		page.backend.on("remove_mod_files", () => ({
			removed: 0,
			replaced: ["base/linux.txt"],
			changed: ["tweaks-hud/mine.txt"],
		}));
		await page.user.click(page.toggle("Tweaks HUD"));
		await page.apply();
		await page.applied();
		const { screen } = page;
		expect(screen.getByText("base/linux.txt")).toBeTruthy();
		expect(screen.getByText("tweaks-hud/mine.txt")).toBeTruthy();
		await page.click("Verify files");
		await waitFor(() =>
			expect(page.work()).toContain("download base/linux.txt"),
		);
		expect(screen.queryByText("tweaks-hud/mine.txt")).toBeNull();
	});
});

describe("versions and options", () => {
	const mods = { ...DEFAULTS, tweaks: true };

	test("another version replaces the files of the one there", async () => {
		const page = await openMods({ mods, modVersions: { tweaks: "2" } });
		const field = page.screen.getByRole("combobox", {
			name: "Version of Tweaks",
		});
		await page.pick(field, "1.0");
		expect(field.textContent).toBe("1.0");
		await page.apply();
		await page.applied();
		expect(page.saved()?.modVersions).toEqual({ tweaks: "1" });
		await waitFor(() =>
			expect(page.work()).toEqual([
				"undo mod:tweaks",
				"remove tweaks",
				// The old version's, before the new one's files come
				"patch mod:tweaks:cleanup",
				"download tweaks/v1.txt",
				"patch mod:tweaks",
			]),
		);
		expect(page.backend.callsOf("remove_mod_files")[0].options).toMatchObject({
			patterns: ["tweaks/"],
			still: [expect.stringContaining("Node.gitignore")],
		});
		expect(page.saved()?.mods?.tweaks).toBe(true);
	});

	test("a version whose old files can't go stays in the draft", async () => {
		const page = await openMods({ mods, modVersions: { tweaks: "2" } });
		page.backend.on("remove_mod_files", () => {
			throw { key: "errors.remove_mod_files.failed", values: {} };
		});
		const field = page.screen.getByRole("combobox", {
			name: "Version of Tweaks",
		});
		await page.pick(field, "1.0");
		await page.apply();
		await waitFor(() =>
			expect(page.backend.callsOf("plugin:dialog|message")).toHaveLength(1),
		);
		await page.screen.findByText("1 change not applied yet");
		expect(field.textContent).toBe("1.0");
		expect(page.saved()?.modVersions).toEqual({ tweaks: "2" });
		expect(page.work()).toEqual(["undo mod:tweaks", "remove tweaks"]);
	});

	test("turns off the mods that need the version there was", async () => {
		const page = await openMods({ mods: { ...mods, "tweaks-hud": true } });
		await page.pick(
			page.screen.getByRole("combobox", { name: "Version of Tweaks" }),
			"1.0",
		);
		expect(page.isOn("Tweaks HUD")).toBe(false);
		expect(page.isOn("Tweaks")).toBe(true);
	});

	test("another option of a choice downloads its files again", async () => {
		const page = await openMods({ mods });
		await page.click("Show details of Tweaks");
		const dialog = await page.dialog("Tweaks");
		await page.pick(
			within(dialog).getByRole("combobox", { name: "Download source" }),
			"GitHub",
		);
		expect(
			within(dialog).getByText(
				"The mod's files download again once you apply.",
			),
		).toBeTruthy();
		await page.apply();
		await page.applied();
		expect(page.saved()?.modChoices).toEqual({ tweaks: { source: "github" } });
		await waitFor(() =>
			expect(page.work()).toEqual([
				"undo mod:tweaks",
				"remove tweaks",
				"download tweaks/v2.txt",
				"patch mod:tweaks",
			]),
		);
		// Only what the new option doesn't have goes
		expect(page.backend.callsOf("remove_mod_files")[0].options).toMatchObject({
			patterns: [],
		});
		expect(page.backend.callsOf("download_file")[0].url).toContain(
			"github.com/github/gitignore/raw",
		);
	});
});

describe("a group's mods", () => {
	test("picking another takes the first one out, then downloads it", async () => {
		const page = await openMods();
		await page.user.click(page.screen.getByRole("radio", { name: /Client B/ }));
		await page.apply();
		await waitFor(() =>
			expect(page.saved()?.mods).toEqual({
				...DEFAULTS,
				"client-a": false,
				"client-b": true,
			}),
		);
		expect(page.work()).toEqual([
			"undo mod:client-a",
			"remove client-a",
			"start client-b",
			"download ClientB.exe",
		]);
	});

	test("the new one waits while the first can't be taken out", async () => {
		const page = await openMods();
		page.backend.on("undo_patches", () => {
			throw { key: "errors.undo_patches.failed", values: {} };
		});
		await page.user.click(page.screen.getByRole("radio", { name: /Client B/ }));
		await page.apply();
		await waitFor(() =>
			expect(page.backend.callsOf("plugin:dialog|message")).toHaveLength(1),
		);
		await page.screen.findByText("2 changes not applied yet");
		expect(page.work()).toEqual(["undo mod:client-a"]);
		expect(page.saved()?.mods).toEqual(DEFAULTS);
	});
});

describe("settings", () => {
	const mods = { ...DEFAULTS, tweaks: true };

	test("a link opens them, and applying writes them", async () => {
		const page = await openMods(
			{ mods },
			{ search: "?mod=tweaks&tab=settings" },
		);
		const dialog = await page.dialog("Tweaks");
		await page.user.type(
			within(dialog).getByRole("textbox", { name: "Nickname" }),
			"Ann",
		);
		await page.apply();
		await page.applied();
		expect(page.saved()?.modSettings).toEqual({ tweaks: { nick: "Ann" } });
		await waitFor(() =>
			expect(page.work()).toEqual(["patch mod:tweaks:settings"]),
		);
	});

	test("show what the file holds once they were written", async () => {
		let nick = "Old";
		const page = await openMods(
			{ mods },
			{
				search: "?mod=tweaks&tab=settings",
				commands: {
					read_config: ({ file }) => [file === "cfg/tweaks.json" ? nick : null],
					patch_config: () => {
						nick = "Ann";
						return 1;
					},
				},
			},
		);
		const dialog = await page.dialog("Tweaks");
		await within(dialog).findByText("The file holds Old now");
		await page.user.type(
			within(dialog).getByRole("textbox", { name: "Nickname" }),
			"Ann",
		);
		await page.apply();
		await within(dialog).findByText("The file holds Ann now");
	});

	test("restoring the defaults deletes the kept files and downloads again", async () => {
		const page = await openMods({ mods: { ...mods, "tweaks-hud": true } });
		page.backend.on("find_files", () => ["tweaks-hud/hud.txt"]);
		await page.click("Show details of Tweaks HUD");
		const dialog = await page.dialog("Tweaks HUD");
		await page.user.click(within(dialog).getByRole("tab", { name: "Files" }));
		await page.user.click(
			await within(dialog).findByRole("button", { name: "Restore defaults" }),
		);
		await page.user.click(
			within(dialog).getByRole("button", { name: "Confirm" }),
		);
		await waitFor(() =>
			expect(page.work()).toContain("download tweaks-hud/hud.txt"),
		);
		expect(page.backend.callsOf("remove_files")).toEqual([
			expect.objectContaining({ patterns: ["tweaks-hud/hud.txt"] }),
		]);
	});
});

describe("the user's own mods", () => {
	test("are copied in and taken out", async () => {
		const page = await openMods(
			{ localMods: [customMod(false)] },
			{ commands: { install_local_mod: () => ["skins/mine.png"] } },
		);
		await page.user.click(page.toggle("My skin"));
		await page.apply();
		await page.applied();
		expect(page.work()).toEqual(["start local:skin", "install local:skin"]);
		expect(page.saved()?.localMods).toMatchObject([
			{ enabled: true, files: ["skins/mine.png"] },
		]);

		page.backend.calls.length = 0;
		await page.user.click(page.toggle("My skin"));
		await page.apply();
		await page.applied();
		expect(page.work()).toEqual(["remove local:skin"]);
		expect(page.backend.callsOf("remove_mod_files")[0].options).toMatchObject({
			patterns: ["./skins/mine.png"],
		});
		expect(page.saved()?.localMods).toMatchObject([
			{ enabled: false, files: [] },
		]);
	});
});

describe("all of them", () => {
	test("turning off the only one that is on offers no way back", async () => {
		const page = await openMods({ mods: { ...DEFAULTS, tweaks: true } });
		await page.user.click(page.toggle("Tweaks"));
		await page.apply();
		await page.applied();
		expect(page.saved()?.modsBefore).toBeUndefined();
	});

	const mods = { ...DEFAULTS, tweaks: true, "tweaks-hud": true };

	test("go off with one button and come back with another", async () => {
		const page = await openMods(
			{ mods, localMods: [customMod(true)] },
			{ commands: { install_local_mod: () => ["skins/mine.png"] } },
		);
		await page.more("Turn off all mods");
		// The client the game needs and its update stay
		expect(page.screen.getByText("3 changes not applied yet")).toBeTruthy();
		await page.apply();
		await page.applied();
		expect(page.saved()?.mods).toEqual({
			...DEFAULTS,
			tweaks: false,
			"tweaks-hud": false,
		});
		expect(page.saved()?.modsBefore?.mods.tweaks.on).toBe(true);

		await page.click("Back as before");
		expect(page.isOn("Tweaks HUD")).toBe(true);
		expect(page.isOn("My skin")).toBe(true);
		await page.apply();
		await waitFor(() => expect(page.saved()?.mods).toEqual(mods));
		await waitFor(() => expect(page.saved()?.modsBefore).toBeUndefined());
		expect(
			page.screen.queryByRole("button", { name: "Back as before" }),
		).toBeNull();
	});

	test("the load order is part of the draft", async () => {
		const page = await openMods({ mods });
		await page.more("Load order");
		const dialog = await page.dialog("Load order");
		const rows = () =>
			within(dialog)
				.getAllByRole("listitem")
				.map((row) => row.textContent);
		expect(rows()).toEqual([
			"1Client A",
			"2Tweaks",
			"3Tweaks HUD",
			"4Game update",
		]);
		// It needs the mod before it
		const up = within(dialog).getByRole("button", {
			name: "Move Tweaks HUD up",
		});
		expect((up as HTMLButtonElement).disabled).toBe(true);
		await page.user.click(
			within(dialog).getByRole("button", { name: "Move Client A down" }),
		);
		expect(rows()?.slice(0, 2)).toEqual(["1Tweaks", "2Client A"]);
		await page.apply();
		await page.applied();
		const order = page.saved()?.modOrder ?? [];
		expect(order.indexOf("tweaks")).toBeLessThan(order.indexOf("client-a"));

		await page.user.click(
			within(dialog).getByRole("button", { name: "Default order" }),
		);
		await page.apply();
		await page.applied();
		expect(page.saved()?.modOrder).toBeUndefined();
	});

	test("a profile saves them and puts them in the draft", async () => {
		const page = await openMods({ mods });
		await page.more("Mod profiles");
		const dialog = await page.dialog("Mod profiles");
		await page.user.type(
			within(dialog).getByPlaceholderText("Name"),
			"With tweaks",
		);
		await page.user.click(within(dialog).getByRole("button", { name: "Save" }));
		await within(dialog).findByText("4 mods on");

		await page.user.click(page.toggle("Tweaks"));
		await page.apply();
		await page.applied();
		await page.user.click(
			within(dialog).getByRole("button", { name: "Use With tweaks" }),
		);
		expect((dialog as HTMLDialogElement).open).toBe(false);
		expect(page.isOn("Tweaks HUD")).toBe(true);
		expect(page.screen.getByText("2 changes not applied yet")).toBeTruthy();
	});

	test("the search and the filters pick the ones shown", async () => {
		const page = await openMods({ localMods: [customMod(false)] });
		const { screen, user } = page;
		await page.show("Custom");
		expect(screen.queryByRole("switch", { name: "Use Tweaks" })).toBeNull();
		expect(page.toggle("My skin")).toBeTruthy();
		await page.show("On");
		expect(screen.queryByRole("switch", { name: "Use Tweaks" })).toBeNull();
		expect(page.toggle("Game update")).toBeTruthy();
		await page.show("All");
		await user.type(screen.getByPlaceholderText("Search mods"), "nothing");
		expect(screen.getByText("No mods match “nothing”.")).toBeTruthy();
	});
});
