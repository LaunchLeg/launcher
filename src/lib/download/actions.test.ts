import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	ActionsDownloadConfig,
	RegistryDetails,
	ResolvedArtifact,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { downloadActions, forgetBuildLookups, resolveActions } = await import(
	"#lib/download/actions.js"
);
const { isTemporary } = await import("#lib/download/retries.js");
const { launchRefresh, outdatedDownloads, resolveChecksums } = await import(
	"#lib/download/checksums.js"
);
const { downloadKey } = await import("#lib/download/items.js");

const build = (run: number): ResolvedArtifact => ({
	name: "win.zip",
	url: `https://nightly.link/o/r/actions/artifacts/${run}.zip`,
	size: 5,
	digest: `sha256:${String(run).repeat(64)}`,
	run,
});

const actions = (
	more: Partial<ActionsDownloadConfig> = {},
): ActionsDownloadConfig => ({
	type: "download",
	source: "actions",
	repo: "o/r",
	workflow: "build.yml",
	branch: "main",
	artifact: "win",
	extract: {},
	...more,
});

const registryOf = (...tasks: ActionsDownloadConfig[]) =>
	({
		id: "r",
		apps: [{ instances: [{ tasks }], mods: [] }],
	}) as unknown as RegistryDetails;

let artifacts: Record<string, ResolvedArtifact>;
let lookups: unknown[];

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	artifacts = { win: build(2) };
	lookups = [];
	forgetBuildLookups();
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		if (cmd === "scoped_checksums") {
			const { downloads } = args as { downloads: { checksum: unknown }[] };
			return downloads.map((d) => d.checksum);
		}
		if (cmd === "resolve_actions") {
			lookups.push(args);
			const wanted = (args as { artifacts: string[] }).artifacts;
			return wanted.map((name) => artifacts[name] ?? null);
		}
		throw new Error(`unexpected ${cmd}`);
	});
});

describe("resolveActions", () => {
	it("looks a branch's builds up once for all of its artifacts", async () => {
		artifacts.linux = build(1);
		const win = actions();
		const linux = actions({ artifact: "linux" });
		const other = actions({ branch: "dev" });
		await resolveActions([win, linux, other], [], true);
		expect(lookups).toEqual([
			{
				repo: "o/r",
				workflow: "build.yml",
				branch: "main",
				artifacts: ["win", "linux"],
			},
			expect.objectContaining({ branch: "dev", artifacts: ["win"] }),
		]);
		expect(win.resolved?.run).toBe(2);
		expect(linux.resolved?.run).toBe(1);
	});

	it("keeps what was found before when it cannot look", async () => {
		const before = actions({ resolved: build(1) });
		vi.mocked(invoke).mockRejectedValue(new Error("offline"));
		// The registry's own value never counts
		const offline = actions({ resolved: build(9) });
		await resolveActions([offline], [before], true);
		expect(offline.resolved?.run).toBe(1);
	});

	it("looks again only after a while, or for a new artifact", async () => {
		const first = actions();
		await resolveActions([first], [], true);
		const again = actions();
		await resolveActions([again], [first], true);
		expect(lookups).toHaveLength(1);
		expect(again.resolved?.run).toBe(2);
		const gone = actions({ artifact: "missing" });
		await resolveActions([again, gone], [first], true);
		expect(lookups).toHaveLength(2);
		expect(gone.resolved).toBeUndefined();
	});
});

describe("downloadActions", () => {
	const failsWith = async (key: string) => {
		vi.mocked(invoke).mockRejectedValue({ key, values: {} });
		const download = actions({ resolved: build(2) });
		const options = { instanceId: "1", installDir: "/g", download };
		return downloadActions(options as DownloadOptions, download, () => {}).then(
			() => undefined,
			(err) => err,
		);
	};

	it("says when nightly.link is down, and is tried again", async () => {
		for (const key of ["connection_lost", "server_busy"]) {
			const err = await failsWith(`errors.download.${key}`);
			expect(err).toMatchObject({
				key: "errors.download.actions_unavailable",
				params: { repo: "o/r" },
			});
			expect(isTemporary(err)).toBe(true);
		}
	});

	it("leaves other failures as they are", async () => {
		expect(await failsWith("errors.download.http_failed")).toMatchObject({
			key: "errors.download.http_failed",
		});
	});
});

describe("actions updates", () => {
	it("has an update when a new build has another hash", async () => {
		const dl = actions();
		await resolveChecksums(registryOf(dl), null, true);
		expect(dl.resolvedChecksum).toBe(build(2).digest);
		const options = {
			instanceId: "1",
			installDir: "/g",
			os: "windows",
			download: dl,
		} as unknown as DownloadOptions;
		const entry = (run: number) =>
			({
				checksums: { [downloadKey(dl)]: build(run).digest },
			}) as unknown as LibraryEntry;
		for (const outdated of [outdatedDownloads, launchRefresh]) {
			expect(await outdated([options], entry(1))).toEqual([options]);
			expect(await outdated([options], entry(2))).toEqual([]);
		}
	});

	it("keeps the same identity whichever build is the newest", () => {
		const key = downloadKey(actions({ resolved: build(1) }));
		expect(downloadKey(actions({ resolved: build(2) }))).toBe(key);
		expect(downloadKey(actions({ branch: "dev" }))).not.toBe(key);
	});
});
