import { describe, expect, it } from "vitest";
import { availableMods } from "#lib/mods/core.js";
import {
	hasFilesFor,
	isSupportedMod,
	modChoices,
	modChoicesChoice,
	modLaunch,
	modParts,
	modPartsWith,
	modPicks,
	modSettingsChoice,
	modVersion,
	settingTasks,
	settingValue,
} from "#lib/mods/parts.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	KnownSetting,
	ModDetails,
} from "#schema/registry.js";

const https = (url: string, os?: string[]) =>
	({
		type: "download",
		source: "https",
		url,
		os,
	}) as unknown as ModDetails["tasks"][number];
const option = (id: string, tasks: unknown[]) => ({ id, name: id, tasks });
const source = (...options: ReturnType<typeof option>[]) =>
	({
		type: "choice",
		id: "source",
		name: "Source",
		options,
	}) as unknown as ModDetails["tasks"][number];

const entryOf = (fields: Partial<LibraryEntry>) => fields as LibraryEntry;

const versioned = {
	id: "loader",
	name: "Loader",
	when: "install",
	tasks: [https("https://x/shared.zip")],
	remove: ["Loader/"],
	versions: [
		{ id: "5", name: "Five", tasks: [https("https://x/5.zip")] },
		{
			id: "6",
			name: "Six",
			default: true,
			tasks: [https("https://x/6.zip")],
			remove: ["Loader6/"],
			launch: { args: [{ value: "-six" }] },
		},
		{
			id: "linux",
			name: "Linux only",
			tasks: [https("https://x/l.zip", ["linux"])],
		},
	],
} as unknown as ModDetails;

describe("versions", () => {
	it("uses the stored pick while offered, else the default", () => {
		expect(modVersion(versioned, undefined, "windows")?.id).toBe("6");
		const picked = entryOf({ modVersions: { loader: "5" } });
		expect(modVersion(versioned, picked, "windows")?.id).toBe("5");
		const gone = entryOf({ modVersions: { loader: "linux" } });
		expect(modVersion(versioned, gone, "windows")?.id).toBe("6");
	});

	it("adds the version's files first and replaces the mod's remove list", () => {
		const parts = modParts(versioned, undefined, "windows");
		expect(parts.downloads.map((d) => (d as { url: string }).url)).toEqual([
			"https://x/6.zip",
			"https://x/shared.zip",
		]);
		expect(parts.remove).toEqual(["Loader6/"]);
		const five = modParts(
			versioned,
			entryOf({ modVersions: { loader: "5" } }),
			"windows",
		);
		expect(five.remove).toEqual(["Loader/"]);
	});

	it("runs the version's tasks and cleanup for the variant", () => {
		const task = (file: string, os?: string[]) => ({
			type: "patch" as const,
			kind: "text" as const,
			file,
			os,
			replace: [{ from: "a", to: "b" }],
		});
		const cleaned = {
			...versioned,
			tasks: [
				...versioned.tasks,
				task("mod.txt"),
				task("linux.txt", ["linux"]),
			],
			cleanup: [task("mod-off.txt")],
			versions: versioned.versions?.map((v) =>
				v.id === "6"
					? {
							...v,
							tasks: [...(v.tasks ?? []), task("six.txt")],
							cleanup: [task("six-off.txt")],
						}
					: v,
			),
		} as ModDetails;
		const files = (tasks: object[]) =>
			tasks.map((t) => (t as { file?: string }).file);
		const six = modParts(cleaned, undefined, "windows");
		// The version's first, so the mod's find its files
		expect(files(six.tasks)).toEqual(["six.txt", "mod.txt"]);
		expect(files(six.cleanup.version)).toEqual(["six-off.txt"]);
		expect(files(six.cleanup.off)).toEqual(["six-off.txt", "mod-off.txt"]);
		expect(files(modParts(cleaned, undefined, "linux").tasks)).toEqual([
			"six.txt",
			"mod.txt",
			"linux.txt",
		]);
		const five = modParts(
			cleaned,
			entryOf({ modVersions: { loader: "5" } }),
			"windows",
		);
		expect(files(five.cleanup.version)).toEqual([]);
		expect(files(five.cleanup.off)).toEqual(["mod-off.txt"]);
	});

	it("offers a mod only with a version for the variant", () => {
		const linuxOnly = {
			...versioned,
			tasks: [],
			versions: [versioned.versions?.[2]],
		} as ModDetails;
		expect(hasFilesFor(linuxOnly, "windows")).toBe(false);
		expect(hasFilesFor(linuxOnly, "linux")).toBe(true);
		const app = {
			mods: [linuxOnly],
		} as unknown as AppDetails;
		expect(availableMods(app, {} as InstanceDetails, "windows")).toEqual([]);
	});
});

const fps = {
	type: "number",
	id: "fps",
	name: "FPS cap",
	default: 144,
	min: 30,
	integer: true,
	targets: [
		{ type: "args", value: "-fps {value}" },
		{ type: "env", name: "FPS_CAP" },
		{
			type: "config",
			file: "cfg/game.json",
			format: "json",
			path: ["video", "fps"],
		},
	],
} as KnownSetting;
const consoleToggle = {
	type: "toggle",
	id: "console",
	name: "Console",
	default: false,
	targets: [
		{
			type: "config",
			file: "Loader/loader.cfg",
			format: "ini",
			path: ["Logging", "Enabled"],
			map: { true: "yes", false: null },
		},
		{ type: "args", value: "-console", if: [true] },
	],
} as KnownSetting;
const nick = {
	type: "text",
	id: "nick",
	name: "Nickname",
	default: "",
	pattern: "^[a-z ]+$",
	targets: [{ type: "args", value: "-name {value}" }],
} as KnownSetting;
const withSettings = {
	id: "tweaks",
	name: "Tweaks",
	when: "install",
	tasks: [],
	settings: [fps, consoleToggle, nick],
} as unknown as ModDetails;

// GitHub for every version, a mirror of version 2 only (Windows), and a
// readme every option gets
const mirrored = {
	id: "tweaks",
	name: "Tweaks",
	when: "install",
	tasks: [
		source(option("github", [https("https://github.example/tweaks.zip")])),
		https("https://x/readme.txt"),
	],
	versions: [
		{ id: "1", name: "1" },
		{
			id: "2",
			name: "2",
			default: true,
			tasks: [
				source(
					option("mirror", [
						https("https://mirror.example/tweaks-2.zip", ["windows"]),
					]),
				),
			],
		},
	],
} as unknown as ModDetails;

const urls = (parts: { downloads: unknown[] }) =>
	(parts.downloads as { url: string }[]).map((download) => download.url);

describe("choices", () => {
	it("offers the options with files for the variant and the version", () => {
		const two = mirrored.versions?.[1];
		const ids = (version: typeof two, os: "windows" | "linux") =>
			modChoices(mirrored, version, os).map((c) => [
				c.id,
				c.options.map((o) => o.id),
			]);
		// One choice of the version's and the mod's, the version's options first
		expect(ids(two, "windows")).toEqual([["source", ["mirror", "github"]]]);
		expect(ids(two, "linux")).toEqual([["source", ["github"]]]);
		expect(ids(mirrored.versions?.[0], "windows")).toEqual([
			["source", ["github"]],
		]);
		expect(modChoices(versioned, undefined, "windows")).toEqual([]);
	});

	it("takes the files of the option picked, and the shared ones", () => {
		const picked = entryOf({ modChoices: { tweaks: { source: "github" } } });
		expect(modPicks(mirrored, picked, "windows")).toEqual({ source: "github" });
		expect(urls(modParts(mirrored, picked, "windows"))).toEqual([
			"https://github.example/tweaks.zip",
			"https://x/readme.txt",
		]);
	});

	it("falls back to the first option offered", () => {
		// Nothing picked yet: the version's mirror comes first
		expect(urls(modParts(mirrored, undefined, "windows"))).toEqual([
			"https://mirror.example/tweaks-2.zip",
			"https://x/readme.txt",
		]);
		// One the registry dropped
		const gone = entryOf({ modChoices: { tweaks: { source: "old" } } });
		expect(modPicks(mirrored, gone, "windows")).toEqual({ source: "mirror" });
		// One the version picked doesn't offer
		const other = entryOf({
			modVersions: { tweaks: "1" },
			modChoices: { tweaks: { source: "mirror" } },
		});
		expect(modPicks(mirrored, other, "windows")).toEqual({ source: "github" });
		expect(urls(modParts(mirrored, other, "windows"))).toEqual([
			"https://github.example/tweaks.zip",
			"https://x/readme.txt",
		]);
	});

	it("shows the parts of picks not applied yet", () => {
		expect(
			urls(
				modPartsWith(mirrored, "windows", {
					version: "2",
					choices: { source: "github" },
				}),
			),
		).toEqual(["https://github.example/tweaks.zip", "https://x/readme.txt"]);
		expect(
			urls(
				modPartsWith(mirrored, "linux", {
					version: "2",
					choices: { source: "mirror" },
				}),
			),
		).toEqual(["https://github.example/tweaks.zip", "https://x/readme.txt"]);
	});

	it("keeps a mod without choices as it was", () => {
		expect(urls(modParts(versioned, undefined, "windows"))).toEqual([
			"https://x/6.zip",
			"https://x/shared.zip",
		]);
	});

	it("records the picks, keeping the others", () => {
		const entry = entryOf({
			modChoices: { other: { a: "x" }, tweaks: { lang: "en" } },
		});
		expect(modChoicesChoice("tweaks", { source: "github" })(entry)).toEqual({
			modChoices: {
				other: { a: "x" },
				tweaks: { lang: "en", source: "github" },
			},
		});
	});
});

describe("settings", () => {
	it("uses a stored value only while it still fits", () => {
		const stored = (value: unknown) =>
			entryOf({ modSettings: { tweaks: { fps: value as number } } });
		expect(settingValue(withSettings, fps, undefined)).toBe(144);
		expect(settingValue(withSettings, fps, stored(60))).toBe(60);
		expect(settingValue(withSettings, fps, stored(10))).toBe(144);
		expect(settingValue(withSettings, fps, stored(60.5))).toBe(144);
		expect(settingValue(withSettings, fps, stored("60"))).toBe(144);
	});

	it("adds arguments and variables, a value with spaces as one argument", () => {
		const entry = entryOf({
			modSettings: { tweaks: { console: true, nick: "big cat" } },
		});
		const launch = modLaunch(withSettings, entry, "windows", "/g");
		expect(launch.parts.slice(1)).toEqual([
			{
				part: "FPS cap",
				env: [{ name: "FPS_CAP", value: "144", append: undefined }],
				argv: ["-fps", "144"],
			},
			{ part: "Console", env: [], argv: ["-console"] },
			{ part: "Nickname", env: [], argv: ["-name", "big cat"] },
		]);
	});

	it("writes only values the user set, mapped, into their files", () => {
		expect(settingTasks(withSettings, undefined, "windows")).toEqual([]);
		const entry = entryOf({
			modSettings: { tweaks: { fps: 60, console: true } },
		});
		expect(settingTasks(withSettings, entry, "windows")).toEqual([
			{
				type: "patch",
				kind: "json",
				file: "cfg/game.json",
				set: [{ path: ["video", "fps"], value: 60 }],
				create: true,
			},
			{
				type: "patch",
				kind: "ini",
				file: "Loader/loader.cfg",
				set: [{ path: ["Logging", "Enabled"], value: "yes" }],
				create: true,
			},
		]);
		// Mapped to null: skipped
		const off = entryOf({ modSettings: { tweaks: { console: false } } });
		expect(settingTasks(withSettings, off, "windows")).toEqual([]);
	});

	it("records and forgets values, keeping the others", () => {
		const entry = entryOf({
			modSettings: { tweaks: { fps: 60 }, other: { a: 1 } },
		});
		expect(
			modSettingsChoice("tweaks", { fps: undefined, console: true })(entry),
		).toEqual({ modSettings: { tweaks: { console: true }, other: { a: 1 } } });
		expect(
			modSettingsChoice("other", { a: undefined })(
				entryOf({ modSettings: { other: { a: 1 } } }),
			),
		).toEqual({ modSettings: undefined });
	});
});

describe("isSupportedMod", () => {
	it("refuses a mod with a task, setting or target it doesn't know", () => {
		expect(isSupportedMod(withSettings)).toBe(true);
		expect(
			isSupportedMod({
				...withSettings,
				tasks: [{ type: "future" }],
			} as ModDetails),
		).toBe(false);
		expect(
			isSupportedMod({
				...withSettings,
				cleanup: [{ type: "patch", kind: "xdelta" }],
			} as ModDetails),
		).toBe(false);
		expect(
			isSupportedMod({
				...withSettings,
				settings: [{ type: "slider", id: "s", name: "S" }],
			} as unknown as ModDetails),
		).toBe(false);
		expect(
			isSupportedMod({
				...withSettings,
				settings: [{ ...fps, targets: [{ type: "registry-key" }] }],
			} as unknown as ModDetails),
		).toBe(false);
	});
});
