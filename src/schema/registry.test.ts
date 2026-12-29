import { describe, expect, it } from "vitest";
import { patchesFor } from "#lib/patches/run.js";
import { downloadConfigSchema } from "#schema/registry/downloads.js";
import { patchTaskSchema } from "#schema/registry/patches.js";
import {
	type AppDetails,
	isKnownTask,
	isSafeRelativePath,
	registrySchema,
} from "#schema/registry.js";

// Each brand's built-in registry, as public/ serves it
const registries = Object.entries(
	import.meta.glob<unknown>("../../public/*/registry.json", {
		eager: true,
		import: "default",
	}),
);

describe("the brands' built-in registries", () => {
	it("are there to check", () => {
		expect(registries.length).toBeGreaterThan(0);
	});

	it.each(registries)("%s matches the registry format", (_file, data) => {
		const result = registrySchema.safeParse(data);
		expect(result.error?.issues ?? []).toEqual([]);
	});
});

describe("launch", () => {
	const app = (launch: unknown) => ({
		id: "r",
		name: "R",
		description: "",
		apps: [
			{
				id: "a",
				name: "A",
				assets: { logo: "/l", card: "/c", background: "/b" },
				launch,
				presets: [{ id: "p", name: "P", args: "-p {installDir}" }],
				instances: [{ version: "1", tasks: [] }],
			},
		],
	});

	it("reads systems the launcher isn't built for", () => {
		const parsed = registrySchema.parse({
			...app({ executable: { macOS: "Game.app", windows: "Game.exe" } }),
		});
		expect(parsed.apps[0]?.launch?.executable).toEqual({
			macos: "Game.app",
			windows: "Game.exe",
		});
		const download = downloadConfigSchema.parse({
			type: "download",
			source: "https",
			url: "https://example.com/game.zip",
			os: ["macos", "Windows"],
		});
		expect(download.os).toEqual(["macos", "windows"]);
	});

	it("reads every shape of executable and arguments as one", () => {
		const parsed = registrySchema.parse(
			app({
				executable: "Game.exe",
				args: ["-a", { value: "-b", os: "Linux" }],
				steam: { appId: 480, runtime: "nope" },
			}),
		);
		const [read] = parsed.apps;
		expect(read?.launch).toEqual({
			executable: { windows: "Game.exe" },
			args: [{ value: "-a" }, { value: "-b", os: ["linux"] }],
			steam: { appId: 480, runtime: undefined },
		});
		expect(read?.presets?.[0]?.args).toEqual([{ value: "-p {installDir}" }]);
		expect(registrySchema.parse(app({ args: "-x" })).apps[0]?.launch).toEqual({
			args: [{ value: "-x" }],
		});
	});

	it("reads a saved registry again the same", () => {
		const parsed = registrySchema.parse(
			app({ executable: { Linux: "game.sh" }, args: "-a" }),
		);
		const again = registrySchema.parse(JSON.parse(JSON.stringify(parsed)));
		expect(again).toEqual(parsed);
	});
});

describe("patch tasks", () => {
	it("lets a program clean up only a folder of its own", () => {
		const reads = (task: object) =>
			patchTaskSchema.safeParse({ type: "patch", kind: "program", ...task })
				.success;
		expect(reads({})).toBe(true);
		expect(reads({ folder: "_setup/", cleanup: true })).toBe(true);
		expect(reads({ cleanup: true })).toBe(false);
		for (const folder of ["", ".", "./", "/", "../x", "C:\\x", "regex:.*"])
			expect(reads({ folder, cleanup: true }), folder).toBe(false);
	});

	const parse = (task: unknown) => patchTaskSchema.parse(task);

	it("knows a patch by its type and kind", () => {
		const task = parse({
			type: "patch",
			kind: "ini",
			file: "a.ini",
			set: [{ path: ["s", "k"], value: 1 }],
		});
		expect(isKnownTask(task)).toBe(true);
		expect(parse(task)).toEqual(task);
	});

	it("reads an XML patch, and refuses paths it can't follow", () => {
		const xml = (edits: object) =>
			parse({ type: "patch", kind: "xml", file: "a.xml", ...edits });
		const set = (...path: (string | number)[]) =>
			xml({ set: [{ path, value: true }] });
		const add = (path: (string | number)[], value: unknown = "x") =>
			xml({ add: [{ path, value }] });
		for (const task of [
			set("a", "b", 1, "@c"),
			set("a", "@c"),
			add(["a", "b"], { "@id": 1, "#text": "x", c: { d: false } }),
			xml({ remove: [["a", "b", 0]] }),
		])
			expect(isKnownTask(task)).toBe(true);
		for (const wrong of [
			() => xml({}),
			() => set(0, "a"),
			() => set("a", 0, 1),
			() => set("@a"),
			() => set("a", "@b", "c"),
			() => add(["a"]),
			() => add(["a", "b", 0]),
			() => add(["a", "@b"]),
			() => add(["a", "b"], ["x"]),
			() => xml({ set: [{ path: ["a"], value: { b: 1 } }] }),
		])
			expect(wrong).toThrow();
	});

	it("keeps a kind or type it doesn't know, to ask for an update", () => {
		expect(isKnownTask(parse({ type: "patch", kind: "xdelta" }))).toBe(false);
		expect(isKnownTask(parse({ type: "download", source: "https" }))).toBe(
			false,
		);
	});

	it("reads deltas and file operations", () => {
		const delta = { type: "patch", kind: "delta", file: "a", diff: "d" };
		expect(isKnownTask(parse(delta))).toBe(true);
		expect(() => parse({ ...delta, source: "abc" })).toThrow();
		expect(() => parse({ ...delta, diff: "../d" })).toThrow();
		const files = (steps: object[]) =>
			parse({ type: "patch", kind: "files", steps });
		expect(
			isKnownTask(
				files([
					{ op: "copy", from: "a/", to: "b/", overwrite: false },
					{ op: "delete", files: ["regex:[.]log$"] },
					{ op: "folder", path: "saves" },
				]),
			),
		).toBe(true);
		expect(() => files([])).toThrow();
		expect(() => files([{ op: "move", from: "a" }])).toThrow();
		expect(() => files([{ op: "folder", path: "/etc" }])).toThrow();
	});

	it("refuses a config patch that changes nothing, or a known kind gone wrong", () => {
		expect(() =>
			parse({ type: "patch", kind: "json", file: "a.json" }),
		).toThrow();
		expect(() =>
			parse({ type: "patch", kind: "text", file: "a.txt", replacements: [] }),
		).toThrow();
	});

	it("runs only a patch's tasks for the variant, and leaves out one with none", () => {
		const text = (file: string, os?: string[]) => ({
			type: "patch",
			kind: "text",
			file,
			os,
			replace: [{ from: "a", to: "b" }],
		});
		const app = {
			patches: [
				{
					id: "both",
					when: "install",
					tasks: [text("a"), text("l", ["linux"])],
				},
				{ id: "linux", when: "install", tasks: [text("l", ["linux"])] },
			],
		} as unknown as AppDetails;
		const windows = patchesFor(app, { version: "1" }, "windows", "install");
		expect(windows.map((p) => [p.id, p.tasks.length])).toEqual([["both", 1]]);
		const linux = patchesFor(app, { version: "1" }, "linux", "install");
		expect(linux.map((p) => [p.id, p.tasks.length])).toEqual([
			["both", 2],
			["linux", 1],
		]);
	});
});

describe("downloads", () => {
	// Read as any source's fields
	const parse = (download: object) =>
		downloadConfigSchema.parse({ type: "download", ...download }) as {
			extract?: object;
			checksum?: unknown;
		};
	const https = { source: "https", url: "https://x/a.zip" };
	const HASH = "a".repeat(64);

	it("reads extract as its options, which parse again the same", () => {
		expect(parse({ ...https, extract: true }).extract).toEqual({});
		expect(parse({ ...https, extract: false }).extract).toBeUndefined();
		const options = parse({
			...https,
			extract: { stripRoot: true, keepArchive: true, password: "pw" },
		});
		expect(options.extract).toEqual({
			stripRoot: true,
			keepArchive: true,
			password: "pw",
		});
		expect(parse(options)).toEqual(options);
	});

	it("needs extract for parts", () => {
		const parts = { ...https, parts: ["https://x/a.part2.rar"] };
		expect(() => parse(parts)).toThrow();
		expect(parse({ ...parts, extract: true }).extract).toEqual({});
	});

	it("takes a single hash only for a download of one file", () => {
		expect(parse({ ...https, checksum: HASH }).checksum).toBe(HASH);
		const steam = {
			source: "steam",
			appId: 1,
			depotId: 2,
			manifestId: "3",
		};
		expect(() => parse({ ...steam, checksum: HASH })).toThrow();
		expect(parse({ ...steam, checksum: { "a.exe": HASH } }).checksum).toEqual({
			"a.exe": HASH,
		});
		expect(parse({ ...steam, checksum: "https://x/sums.txt" }).checksum).toBe(
			"https://x/sums.txt",
		);
	});

	it("is marked as a download", () => {
		expect(() => downloadConfigSchema.parse(https)).toThrow();
	});
});

describe("isSafeRelativePath", () => {
	it("accepts paths inside the instance folder", () => {
		for (const ok of ["a.txt", "dir/file.dll", "dir\\file.dll"])
			expect(isSafeRelativePath(ok)).toBe(true);
	});

	it("refuses paths that leave it", () => {
		for (const bad of ["../x", "/etc/passwd", "C:\\Windows", "a/../../b", " "])
			expect(isSafeRelativePath(bad)).toBe(false);
	});
});

describe("tasks", () => {
	const withTasks = (tasks: unknown[]) =>
		registrySchema.parse({
			id: "r",
			name: "R",
			description: "",
			apps: [
				{
					id: "a",
					name: "A",
					assets: { logo: "/l", card: "/c", background: "/b" },
					instances: [{ version: "1", tasks }],
				},
			],
		}).apps[0]?.instances[0]?.tasks;

	it("keeps a task of a kind this launcher doesn't know, to ask for an update", () => {
		const later = { type: "download", source: "ipfs", cid: "bafy" };
		const tool = { type: "tool", id: "x" };
		const kind = { type: "patch", kind: "xdelta", file: "a.bin" };
		expect(withTasks([later, tool, kind])).toEqual([later, tool, kind]);
	});

	it("refuses a known task written wrong", () => {
		// An HTTPS download without its address
		expect(() =>
			withTasks([{ type: "download", source: "https", path: "a.zip" }]),
		).toThrow();
		expect(() =>
			withTasks([{ type: "patch", kind: "text", file: "a.txt" }]),
		).toThrow();
		expect(() => withTasks([{ type: "choice", id: "c", name: "C" }])).toThrow();
	});
});
