import { describe, expect, it, vi } from "vitest";
import { gameChanges } from "#lib/cloud/apply.js";
import {
	emptyState,
	type SyncState,
	syncData,
	syncedData,
	withNames,
} from "#lib/cloud/sync.js";
import { LauncherError } from "#lib/core/errors.js";
import type { LauncherData } from "#schema/launcherData.js";

const data = (part: Partial<LauncherData> = {}): LauncherData =>
	syncedData({
		format: "launcher-data",
		version: 1,
		shelf: {},
		...part,
	});
const played = (seconds: number): LauncherData["games"] => ({
	a: { playtime: { main: { seconds, launches: 1 } } },
});
const seconds = (of: LauncherData | undefined) =>
	of?.games.a?.playtime?.main?.seconds;

const makeServer = () => ({
	revision: 0,
	data: null as LauncherData | null,
	loseAnswer: false,
	before: undefined as (() => void) | undefined,
});
type Server = ReturnType<typeof makeServer>;

/** A launcher that takes in everything but registries, as the real one. */
const makeComputer = (server: Server, start: LauncherData) => {
	const computer = {
		data: start,
		state: emptyState("me") as SyncState,
		applied: vi.fn(),
		failAfter: false,
		sync: async () => {
			computer.state = await syncData(
				{
					read: async () => computer.data,
					apply: async (own, merged, done) => {
						computer.applied(own, merged);
						const { registries } = computer.data;
						computer.data = {
							...merged,
							registries: registries.filter(({ url }) =>
								merged.registries.some((kept) => kept.url === url),
							),
							games: Object.fromEntries(
								Object.entries(merged.games).map(([id, game]) => [
									id,
									{
										...computer.data.games[id],
										...gameChanges(
											computer.data.games[id] ?? {},
											own.games[id],
											game,
										),
									},
								]),
							),
						};
						for (const id of Object.keys(merged.games)) done(id);
						if (computer.failAfter) {
							computer.failAfter = false;
							throw new Error("disk full");
						}
					},
					save: async (state) => {
						computer.state = state;
					},
					fetch: async () => ({
						revision: server.revision,
						data: structuredClone(server.data),
					}),
					send: async (revision, sent) => {
						server.before?.();
						server.before = undefined;
						if (revision !== server.revision)
							throw new LauncherError("errors.cloud.data_changed");
						server.revision++;
						server.data = structuredClone(sent);
						if (server.loseAnswer) {
							server.loseAnswer = false;
							throw new LauncherError("errors.cloud.unreachable");
						}
						return server.revision;
					},
				},
				computer.state,
			);
		},
	};
	return computer;
};

describe("withNames", () => {
	it("names the games, and keeps the name the cloud has", () => {
		const own = data({ games: { ...played(1), b: { note: "Hi" } } });
		const names = (base?: LauncherData) =>
			Object.values(
				withNames(own, base, (id) => (id === "a" ? "Alpha" : undefined)).games,
			).map(({ name }) => name);
		expect(names()).toEqual(["Alpha", undefined]);
		expect(names(data({ games: { a: { name: "Alfa" } } }))).toEqual([
			"Alfa",
			undefined,
		]);
	});

	it("settles when two computers name a game differently", async () => {
		const server = makeServer();
		const a = makeComputer(server, data());
		const b = makeComputer(server, data());
		const sync = async (computer: typeof a, name: string) => {
			computer.data = withNames(
				{ ...computer.data, games: played(1) },
				computer.state.base,
				() => name,
			);
			await computer.sync();
		};
		await sync(a, "Alpha");
		await sync(b, "Alfa");
		await sync(a, "Alpha");
		const { revision } = server;
		await sync(b, "Alfa");
		await sync(a, "Alpha");
		expect(server.revision).toBe(revision);
		expect(server.data?.games.a?.name).toBeTruthy();
	});
});

describe("syncData", () => {
	it("brings two computers together, and then has nothing to do", async () => {
		const server = makeServer();
		const a = makeComputer(
			server,
			data({ settings: { language: "pl" }, games: played(100) }),
		);
		const b = makeComputer(server, data({ games: played(40) }));
		await a.sync();
		await b.sync();
		expect(b.data.settings).toEqual({ language: "pl" });
		expect(seconds(b.data)).toBe(100);

		a.data = { ...a.data, games: played(110) };
		b.data = { ...b.data, games: played(105) };
		await a.sync();
		await b.sync();
		await a.sync();
		expect([seconds(a.data), seconds(b.data)]).toEqual([115, 115]);

		const { revision } = server;
		a.applied.mockClear();
		await a.sync();
		await b.sync();
		expect(server.revision).toBe(revision);
		expect(a.applied).not.toHaveBeenCalled();
	});

	it("counts nothing twice when an answer is lost or another gets in between", async () => {
		const server = makeServer();
		const a = makeComputer(server, data({ games: played(100) }));
		await a.sync();
		a.data = { ...a.data, games: played(130) };
		server.loseAnswer = true;
		await expect(a.sync()).rejects.toThrow();
		await a.sync();
		expect([seconds(a.data), seconds(server.data ?? undefined)]).toEqual([
			130, 130,
		]);

		const b = makeComputer(server, data());
		await b.sync();
		a.data = { ...a.data, games: played(140) };
		server.before = () => {
			server.revision++;
			server.data = data({ games: played(135) });
		};
		await a.sync();
		await b.sync();
		expect([seconds(a.data), seconds(b.data)]).toEqual([145, 145]);
	});

	it("counts nothing twice when taking it in stopped half way", async () => {
		const server = makeServer();
		const a = makeComputer(server, data({ games: played(100) }));
		const b = makeComputer(server, data());
		await a.sync();
		await b.sync();
		a.data = { ...a.data, games: played(130) };
		await a.sync();
		b.data = { ...b.data, games: played(105) };
		b.failAfter = true;
		await expect(b.sync()).rejects.toThrow("disk full");
		await b.sync();
		expect([seconds(b.data), seconds(server.data ?? undefined)]).toEqual([
			135, 135,
		]);
	});

	it("leaves new registries for the player, and removes those removed", async () => {
		const registry = { name: "Mine", url: "https://example.com/r.json" };
		const server = makeServer();
		const a = makeComputer(server, data({ registries: [registry] }));
		const b = makeComputer(server, data());
		await a.sync();
		await b.sync();
		expect(b.data.registries).toEqual([]);
		expect(b.state.waiting).toEqual([registry]);
		// Not adding it here doesn't take it from the other
		b.state.waiting = [{ ...registry, ignored: true }];
		b.data = { ...b.data, settings: { language: "it" } };
		await b.sync();
		await a.sync();
		expect(a.data.registries).toEqual([registry]);
		expect(b.state.waiting).toEqual([{ ...registry, ignored: true }]);

		b.data = { ...b.data, registries: [registry] };
		await b.sync();
		expect(b.state.waiting).toEqual([]);
		b.data = { ...b.data, registries: [] };
		await b.sync();
		await a.sync();
		expect(a.data.registries).toEqual([]);
	});

	it("starts over with a server that lost its data", async () => {
		const server = makeServer();
		const a = makeComputer(server, data({ games: played(100) }));
		await a.sync();
		await a.sync();
		Object.assign(server, makeServer());
		await a.sync();
		expect(seconds(server.data ?? undefined)).toBe(100);
	});

	it("takes no startup presets, whatever the server sends", () => {
		const { games } = syncedData({
			format: "launcher-data",
			version: 1,
			shelf: {},
			games: {
				a: {
					userPresets: [{ id: "user:1", name: "Bad", args: "-run evil" }],
					note: "ok",
				},
			},
		});
		expect(games).toEqual({ a: { note: "ok" } });
	});
});
