import { describe, expect, it } from "vitest";
import {
	type DeepLink,
	gameLink,
	launchLink,
	parseDeepLink,
	routeFor,
} from "#lib/system/links.js";

const link = (raw: string): DeepLink => {
	const parsed = parseDeepLink(raw);
	if (!parsed.ok) throw new Error(`refused: ${parsed.problem}`);
	return parsed.link;
};

describe("parseDeepLink", () => {
	it("reads the app list, an app and an instance", () => {
		expect(link("launchleg://apps")).toEqual({ kind: "apps" });
		expect(link("launchleg://apps/game")).toEqual({
			kind: "app",
			appId: "game",
		});
		expect(link("launchleg://apps/game/instances/1.0")).toEqual({
			kind: "instance",
			appId: "game",
			instanceId: "1.0",
		});
	});

	it("takes a cloud's code only with its state", () => {
		const code = "c".repeat(43);
		const state = "s".repeat(43);
		expect(
			link(`launchleg://cloud/connect?code=${code}&state=${state}`),
		).toEqual({ kind: "connectCloud", code, state });
		for (const bad of [
			`cloud/connect?code=${code}`,
			`cloud/connect?state=${state}`,
			`cloud/connect?code=${code}%2F&state=${state}`,
			`cloud/other?code=${code}&state=${state}`,
			"cloud",
		])
			expect(parseDeepLink(`launchleg://${bad}`).ok, bad).toBe(false);
	});

	it("ignores the scheme's case, surrounding space and a fragment", () => {
		expect(link("  LaunchLeg://apps/game#top ")).toEqual({
			kind: "app",
			appId: "game",
		});
	});

	it("opens settings on the instance section by default", () => {
		expect(link("launchleg://apps/game/instances/1/settings")).toMatchObject({
			kind: "settings",
			section: "instance",
		});
	});

	it("opens every settings section by name", () => {
		for (const section of ["instance", "mods", "app", "launcher", "downloads"])
			expect(
				link(`launchleg://apps/game/instances/1/settings/${section}`),
			).toMatchObject({ kind: "settings", section });
	});

	it("refuses an unknown settings section", () => {
		expect(
			parseDeepLink("launchleg://apps/game/instances/1/settings/nope"),
		).toEqual({ ok: false, problem: "invalid" });
	});

	it("opens a mod's details on the mods section", () => {
		expect(link("launchleg://apps/game/instances/1/mods/bepinex")).toEqual({
			kind: "settings",
			appId: "game",
			instanceId: "1",
			section: "mods",
			modId: "bepinex",
		});
	});

	it("keeps + in launch parameters", () => {
		expect(
			link(
				"launchleg://apps/game/instances/1/launch?args=+connect%20host:7777",
			),
		).toEqual({
			kind: "launch",
			appId: "game",
			instanceId: "1",
			args: ["+connect", "host:7777"],
		});
	});

	it("refuses parameters cmd would treat specially", () => {
		for (const args of ["a%26b", "a|b", "%25PATH%25", "%22quoted%22"])
			expect(
				parseDeepLink(`launchleg://apps/game/instances/1/launch?args=${args}`),
			).toEqual({ ok: false, problem: "unsafe_args" });
	});

	it("refuses folders on another computer, and keeps web addresses", () => {
		const parse = (args: string) =>
			parseDeepLink(`launchleg://apps/game/instances/1/launch?args=${args}`);
		for (const args of [
			"//server/share",
			"-mod=//server/share",
			"-mod://server/share",
			"-a%20b,//server/x",
			"file://server/x",
		])
			expect(parse(args), args).toEqual({ ok: false, problem: "unsafe_args" });
		for (const args of ["https://example.com/a", "-url=steam://x/1", "a/b"])
			expect(parse(args).ok, args).toBe(true);
	});

	it("adds only https registries", () => {
		expect(
			link("launchleg://registries/add?url=https%3A%2F%2Fexample.com%2Fr.json"),
		).toEqual({ kind: "addRegistry", url: "https://example.com/r.json" });
		expect(
			parseDeepLink("launchleg://registries/add?url=http://example.com"),
		).toEqual({ ok: false, problem: "unsafe_url" });
	});

	it("takes the registry of a game or a version, over https only", () => {
		const registry = "https://example.com/r.json?a=1&b=2";
		for (const instanceId of [undefined, "1.0"]) {
			const shared = gameLink({ appId: "my game's", instanceId, registry });
			expect(link(shared)).toMatchObject({ appId: "my game's", registry });
		}
		expect(
			parseDeepLink("launchleg://apps/game?registry=http://example.com"),
		).toEqual({ ok: false, problem: "unsafe_url" });
		expect(
			link(
				"launchleg://apps/game/instances/1/launch?registry=https://example.com",
			),
		).not.toHaveProperty("registry");
	});

	it("puts a shared link in its page's fragment", () => {
		expect(gameLink({ appId: "a b" }, "https://example.com/open")).toBe(
			"https://example.com/open#apps/a%20b",
		);
	});

	it("refuses other schemes, dot segments and control characters", () => {
		for (const raw of [
			"https://apps",
			"other://apps",
			"launchleg://apps/../secret",
			"launchleg://apps/a%00b",
			"launchleg://apps/game/instances/1/settings/mods/extra",
			"launchleg://nothing",
		])
			expect(parseDeepLink(raw).ok).toBe(false);
	});
});

describe("routeFor", () => {
	it("routes every link that opens a page", () => {
		expect(routeFor(link("launchleg://apps"))).toBe("/apps");
		expect(routeFor(link("launchleg://apps/my%20game"))).toBe(
			"/apps/my%20game",
		);
		expect(routeFor(link("launchleg://apps/g/instances/1/launch"))).toBe(
			"/apps/g/instances/1",
		);
		expect(routeFor(link("launchleg://apps/g/instances/1/settings/app"))).toBe(
			"/apps/g/instances/1/settings/app",
		);
		expect(routeFor(link("launchleg://apps/g/instances/1/mods/a%26b"))).toBe(
			"/apps/g/instances/1/settings/mods?mod=a%26b",
		);
	});

	it("routes nowhere for adding a registry", () => {
		expect(
			routeFor(link("launchleg://registries/add?url=https://example.com")),
		).toBeUndefined();
	});
});

describe("launchLink", () => {
	it("reads back as a launch of the same instance, without parameters", () => {
		for (const [appId, instanceId] of [
			["example.game", "central"],
			["a b", "1.0/x"],
			["it's", "(beta)!*"],
		]) {
			const raw = launchLink(appId, instanceId);
			expect(raw).toMatch(/^launchleg:\/\/[A-Za-z0-9%._~/:-]+$/);
			expect(link(raw)).toEqual({
				kind: "launch",
				appId,
				instanceId,
				args: [],
			});
		}
	});
});
