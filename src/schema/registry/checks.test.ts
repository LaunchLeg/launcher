import { describe, expect, it } from "vitest";
import type { RegistryDetails } from "./app.ts";
import { registryProblems, registryWarnings } from "./checks.ts";

const registry = (app: Record<string, unknown>) =>
	({
		id: "r",
		name: "R",
		description: "",
		apps: [{ id: "a", instances: [], ...app }],
	}) as unknown as RegistryDetails;

describe("registryProblems", () => {
	it("warns when Thunderstore has nothing to find the game by", () => {
		const warnings = (modSource: object, steam?: number) =>
			registryWarnings(
				registry({
					modSources: [{ type: "thunderstore", ...modSource }],
					launch: { steam: { appId: steam } },
				}),
			);
		const missing = [
			"a: thunderstore modSources has no community, and no Steam app to find it by",
		];
		expect(warnings({})).toEqual(missing);
		expect(warnings({}, 480)).toEqual(missing);
		expect(warnings({}, 1234)).toEqual([]);
		expect(warnings({ steamAppId: 1234 })).toEqual([]);
		expect(warnings({ community: "x" })).toEqual([]);
	});

	it("finds a mod site named twice for a version", () => {
		const gamebanana = { type: "gamebanana", game: 1 };
		expect(
			registryProblems(
				registry({
					instances: [
						{ version: "1", tasks: [] },
						{ version: "2", tasks: [] },
					],
					modSources: [gamebanana, { ...gamebanana, instances: ["2"] }],
				}),
			),
		).toEqual(["a: instance 2 has two gamebanana modSources"]);
	});

	it("finds unknown and repeated preset groups and ids", () => {
		expect(
			registryProblems(
				registry({
					presetGroups: [
						{ id: "g", name: "G" },
						{ id: "g", name: "G2" },
					],
					presets: [
						{ id: "p", name: "P", args: "-p", group: "nope" },
						{ id: "q", name: "Q", args: "-w", os: ["windows"] },
						{ id: "q", name: "Q", args: "-l", os: ["linux"] },
					],
				}),
			),
		).toEqual([
			"a: defines preset group g twice",
			"a: preset p is in group nope, which isn't defined",
			"a: defines preset q twice",
		]);
	});

	it("checks a tool's presets, and executables presets can't have", () => {
		const other = { windows: "Other.exe" };
		expect(
			registryProblems({
				...registry({
					platform: "switch",
					launch: { file: "game.nsp" },
					presets: [{ id: "p", name: "P", executable: other }],
				}),
				tools: [
					{
						id: "t",
						name: "T",
						keep: ["other.exe"],
						presets: [{ id: "q", name: "Q", group: "no", executable: other }],
						tasks: [],
					},
				],
			} as unknown as RegistryDetails),
		).toEqual([
			"a: preset p names an executable, but a tool opens the game",
			"t: preset q is in group no, which isn't defined",
			"t: keep has the executable Other.exe, which then never updates",
		]);
	});

	it("finds earlier ids that are still in use, or had by two", () => {
		const renamed = registry({
			renamedFrom: ["a", "old"],
			instances: [
				{ version: "1", renamedFrom: ["2", "0"], tasks: [] },
				{ version: "2", renamedFrom: ["0"], tasks: [] },
			],
		});
		expect(registryProblems(renamed)).toEqual([
			"a: renamedFrom names a, which is still defined",
			"a: instance 1: renamedFrom names 2, which is still an instance",
			"a: renamedFrom names 0 more than once",
		]);
	});

	it("finds repeated versions and instances mods and patches don't have", () => {
		expect(
			registryProblems(
				registry({
					patches: [
						{ id: "x", tasks: [], instances: ["1", "3"] },
						{ id: "y", tasks: [], instances: [] },
					],
					mods: [{ id: "m" }, { id: "m", instances: ["2"] }],
					instances: [{ version: "1" }, { version: "2" }, { version: "2" }],
				}),
			),
		).toEqual([
			"a: defines instance 2 twice",
			"a: patch x names instance 3, which isn't defined",
			"a: patch y is for no instance (an empty instances list)",
			"a: defines mod m twice",
		]);
	});

	it("finds save paths the launcher would refuse", () => {
		expect(
			registryProblems(
				registry({
					saves: [
						{ base: "documents", path: "My Games/*" },
						{ base: "documents", path: "*/Game" },
						{ path: "*.*" },
						{ path: "saves/**" },
						{ base: "steamUserData", path: "730/local/cfg/*.cfg" },
						{ base: "steamUserData", path: "config" },
					],
					instances: [
						{ version: "1", saves: [{ base: "desktop", path: "x" }] },
						{ version: "2", saves: [{ path: "save?.dat" }] },
					],
				}),
			),
		).toEqual([
			"a: saves */Game: its first name has to be written out",
			"a: saves *.*: takes in the whole base folder",
			"a: saves saves/**: ** doesn't reach into folders, name each with a *",
			"a: saves config: its first name has to be the game's app id",
			"a: instance 1 saves x: unknown base desktop",
		]);
	});

	it("finds patches named like the runs of tasks", () => {
		expect(
			registryProblems(
				registry({
					patches: [
						{ id: "mod:x", tasks: [] },
						{ id: "task:1", tasks: [] },
						{ id: "model", tasks: [] },
					],
				}),
			),
		).toEqual([
			"a: patch mod:x starts with mod:, kept for the launcher",
			"a: patch task:1 starts with task:, kept for the launcher",
		]);
	});

	it("checks an instance's choices", () => {
		const option = (id: string, more: object = {}) => ({
			id,
			name: id,
			tasks: [{ type: "download", source: "https" }],
			...more,
		});
		expect(
			registryProblems(
				registry({
					instances: [
						{
							version: "1",
							tasks: [
								{
									type: "choice",
									id: "source",
									options: [
										option("steam", { default: true }),
										option("steam"),
										option("torrent", { default: true }),
										{ id: "empty", name: "Empty", tasks: [] },
									],
								},
								{ type: "choice", id: "source", options: [option("x")] },
							],
						},
					],
				}),
			),
		).toEqual([
			"a: 1 defines choice source twice",
			"a: 1 choice source defines option steam twice",
			"a: 1 choice source has more than one default option",
			"a: 1 choice source option empty has no tasks",
		]);
	});

	it("checks a mod's choices, its versions' included", () => {
		const choice = (options: object[]) => ({
			type: "choice",
			id: "source",
			options,
		});
		expect(
			registryProblems(
				registry({
					mods: [
						{
							id: "m",
							tasks: [
								choice([
									{ id: "github", name: "GitHub", tasks: [] },
									{ id: "empty", name: "Empty", tasks: [] },
								]),
							],
							// The version gives the mod's empty option its files
							versions: [
								{
									id: "1",
									name: "1",
									tasks: [
										choice([
											{
												id: "github",
												name: "GitHub",
												tasks: [{ type: "download", source: "https" }],
											},
										]),
									],
								},
							],
						},
					],
				}),
			),
		).toEqual(["a: mod m choice source option empty has no tasks"]);
	});

	it("checks a mod's versions and settings", () => {
		expect(
			registryProblems(
				registry({
					mods: [
						{
							id: "m",
							versions: [
								{ id: "1", default: true },
								{ id: "1", default: true },
							],
							settings: [
								{
									type: "select",
									id: "c",
									options: [{ value: "a" }, { value: "b" }],
									default: "z",
									targets: [{ type: "env", if: ["q"] }],
								},
								{ type: "number", id: "n", default: 5, min: 10 },
								{ type: "toggle", id: "n" },
							],
						},
					],
				}),
			),
		).toEqual([
			"a: mod m defines version 1 twice",
			"a: mod m has more than one default version",
			"a: mod m defines setting n twice",
			"a: mod m setting c defaults to z, not an option",
			"a: mod m setting c has a target for q, not an option",
			"a: mod m setting n defaults to 5, out of its range",
		]);
	});

	it("finds unknown, repeated and empty setting groups", () => {
		expect(
			registryProblems(
				registry({
					mods: [
						{
							id: "m",
							settingGroups: [
								{ id: "video", name: "Video" },
								{ id: "video", name: "Video" },
								{ id: "audio", name: "Audio" },
							],
							settings: [
								{ type: "toggle", id: "a", group: "video" },
								{ type: "toggle", id: "b", group: "nope" },
								{ type: "toggle", id: "c" },
							],
						},
					],
				}),
			),
		).toEqual([
			"a: mod m defines setting group video twice",
			"a: mod m setting group audio has no settings",
			"a: mod m setting b is in group nope, which isn't defined",
		]);
	});
});

describe("mod groups", () => {
	it("finds unknown, repeated and empty groups", () => {
		expect(
			registryProblems(
				registry({
					modGroups: [
						{ id: "client", name: "C" },
						{ id: "client", name: "C" },
						{ id: "empty", name: "E" },
					],
					mods: [
						{ id: "a", group: "client" },
						{ id: "b", group: "nope" },
					],
				}),
			),
		).toEqual([
			"a: defines mod group client twice",
			"a: mod group empty has no mods",
			"a: mod b is in group nope, which isn't defined",
		]);
	});
});

describe("mod categories", () => {
	it("finds mods, versions and defaults requires and conflicts can't meet", () => {
		expect(
			registryProblems(
				registry({
					mods: [
						{ id: "u", versions: [{ id: "1", default: true }, { id: "2" }] },
						{ id: "plain" },
						{
							id: "d",
							default: true,
							requires: [{ mod: "u", versions: ["2", "9"] }, { mod: "gone" }],
							conflicts: [{ mod: "plain", versions: ["1"] }],
						},
					],
				}),
			),
		).toEqual([
			"a: mod d requires u 9, which isn't defined",
			"a: default mod d requires u at a version other than its default, so it is left unused",
			"a: mod d requires gone, which isn't defined",
			"a: mod d conflicts with versions of plain, which has none",
		]);
	});

	it("finds unknown, repeated and empty mod groups", () => {
		expect(
			registryProblems(
				registry({
					modGroups: [
						{ id: "maps", name: "M" },
						{ id: "maps", name: "M2" },
						{ id: "empty", name: "E" },
					],
					mods: [
						{ id: "a", group: "maps" },
						{ id: "b", group: "nope" },
					],
				}),
			),
		).toEqual([
			"a: defines mod group maps twice",
			"a: mod group empty has no mods",
			"a: mod b is in group nope, which isn't defined",
		]);
	});

	it("finds a tool whose id is an app's or another tool's", () => {
		expect(
			registryProblems({
				id: "r",
				name: "R",
				description: "",
				apps: [{ id: "r.eden", instances: [] }],
				tools: [
					{ id: "r.eden", tasks: [] },
					{ id: "r.dos", tasks: [] },
					{ id: "r.dos", tasks: [] },
				],
			} as unknown as RegistryDetails),
		).toEqual([
			"defines app or tool r.eden twice",
			"defines app or tool r.dos twice",
		]);
	});

	it("finds a game a tool can't open and a tool that opens no file", () => {
		expect(
			registryProblems({
				id: "r",
				name: "R",
				description: "",
				apps: [
					{
						id: "r.both",
						platform: "switch",
						launch: { file: "a.nsp", executable: { windows: "a.exe" } },
						instances: [{ version: "1" }],
					},
					{
						id: "r.lost",
						launch: { file: "a.nsp" },
						instances: [{ version: "1" }],
					},
					{ id: "r.bare", platform: "switch", instances: [{ version: "1" }] },
					{
						id: "r.ok",
						launch: { tool: "r.eden" },
						instances: [{ version: "1", launch: { file: "a.nsp" } }],
					},
				],
				tools: [
					{
						id: "r.eden",
						tasks: [],
						run: { args: [{ value: "-f -g" }] },
					},
				],
			} as unknown as RegistryDetails),
		).toEqual([
			"r.both: the app names both a file and an executable",
			"r.lost: instance 1 names a file but no platform or tool to open it",
			"r.bare: instance 1 has a platform or tool but no file for it to open",
			"r.eden: run doesn't pass {file}",
		]);
	});

	it("finds executables a keep list has, which would never update", () => {
		expect(
			registryProblems(
				registry({
					launch: { executable: { windows: "Bin/Game.exe", linux: "game" } },
					keep: ["bin/", "saves/"],
					mods: [
						{
							id: "client",
							name: "Client",
							keep: ["regex:^client[.]exe$"],
							launch: { executable: { windows: "client.exe" } },
							tasks: [],
						},
					],
				}),
			),
		).toEqual([
			"a: keep has the executable Bin/Game.exe, which then never updates",
			"a: keep has the executable client.exe, which then never updates",
		]);
		expect(
			registryProblems({
				...registry({}),
				apps: [],
				tools: [
					{
						id: "r.eden",
						tasks: [],
						keep: ["user/"],
						launch: { executable: { windows: "eden.exe" } },
					},
				],
			} as unknown as RegistryDetails),
		).toEqual([]);
	});

	it("warns of a game a tool opens with no tool for it in the registry", () => {
		const games = {
			...registry({}),
			apps: [
				{
					id: "r.a",
					platform: "Switch",
					launch: { file: "a.nsp" },
					instances: [{ version: "1" }],
				},
				{
					id: "r.b",
					platform: "ps2",
					launch: { file: "b.iso" },
					instances: [{ version: "1" }],
				},
				{
					id: "r.c",
					launch: { file: "c.wad", tool: "r.doom" },
					instances: [{ version: "1" }],
				},
			],
			tools: [
				{
					id: "r.eden",
					platforms: ["switch"],
					run: { args: [{ value: "{file}" }] },
					tasks: [],
				},
			],
		} as unknown as RegistryDetails;
		expect(registryWarnings(games)).toEqual([
			"r.b: instance 1 has no tool here to open it (platform ps2); fine when another registry has one",
			"r.c: instance 1 has no tool here to open it (r.doom); fine when another registry has one",
		]);
	});

	it("checks the paths of file operations and deltas", () => {
		const files = (steps: object[]) => ({
			type: "patch",
			kind: "files",
			steps,
		});
		const delta = (more: object) => ({
			type: "patch",
			kind: "delta",
			file: "a.dll",
			diff: "a.bsdiff",
			source: "0".repeat(64),
			...more,
		});
		const checked = registry({
			patches: [
				{
					id: "p",
					tasks: [
						files([
							{ op: "copy", from: "mods/", to: "plugins" },
							{ op: "move", from: "regex:[.]log$", to: "logs/" },
							{ op: "move", from: "../a", to: "b" },
							{ op: "delete", files: ["regex:^../x", "C:\\x"] },
						]),
					],
				},
			],
			mods: [
				{
					id: "m",
					cleanup: [delta({ diff: ".launcher-backup/a" })],
					versions: [
						{
							id: "1",
							tasks: [
								{
									type: "choice",
									id: "c",
									options: [
										{
											id: "o",
											tasks: [delta({ diff: "a.dll", source: undefined })],
										},
									],
								},
							],
						},
					],
				},
			],
		});
		expect(registryProblems(checked)).toEqual([
			'a: patch p files task: mods/ needs a folder to go to: end plugins in "/"',
			"a: patch p files task: ../a leaves the instance directory",
			"a: patch p files task: C:\\x leaves the instance directory",
			"a: mod m delta task: .launcher-backup/a is in a folder the launcher keeps for itself",
			"a: mod m version 1 delta task: a.dll can't be its own diff",
		]);
		expect(registryWarnings(checked)).toEqual([
			"a: mod m version 1 delta task: without a source hash, another version of a.dll is patched too, and broken",
		]);
	});
});
