import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type PageDownloadConfig,
	type RegistryDetails,
	registrySchema,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { findPageName, forgetPages, pageFile, pageFileName, pageFileSize } =
	await import("#lib/download/hosts.js");
const { resolveChecksums, scopedChecksums } = await import(
	"#lib/download/checksums.js"
);

const PAGE = "https://vikingfile.com/f/AbCdEf1234";
const PART = "https://vikingfile.com/f/Part2";
const OTHER = "https://example.com/file";

const page = (more: Partial<PageDownloadConfig> = {}): PageDownloadConfig => ({
	type: "download",
	source: "page",
	url: PAGE,
	...more,
});

let files: Record<string, object>;
let asked: string[][];

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	forgetPages();
	asked = [];
	files = { [PAGE]: { name: "game.zip", size: 1234, estimated: false } };
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		if (cmd === "scoped_checksums")
			return (args as { downloads: { name?: string }[] }).downloads.map(
				({ name }) => name ?? null,
			);
		if (cmd !== "page_files") throw new Error(`unexpected ${cmd}`);
		const { urls } = args as { urls: string[] };
		asked.push(urls);
		return urls.map((url) => files[url] ?? null);
	});
});

describe("pageFileSize", () => {
	it("gives the size of the one page, also an archive part's", async () => {
		files[PART] = { name: "game.part2.rar", size: 50, estimated: true };
		expect(await pageFileSize(PART)).toBe(50);
		expect(await pageFileSize(PAGE)).toBe(1234);
	});

	it("gives none when the host does not say or answer", async () => {
		expect(await pageFileSize(OTHER)).toBeUndefined();
		vi.mocked(invoke).mockRejectedValueOnce(new Error("offline"));
		expect(await pageFileSize(PAGE)).toBeUndefined();
	});
});

describe("pageFile", () => {
	it("asks once per page, also while it is being asked about", async () => {
		const both = await Promise.all([pageFile(page()), pageFile(page())]);
		expect(both.map((file) => file?.size)).toEqual([1234, 1234]);
		await pageFile(page({ path: "data/" }));
		expect(asked).toEqual([[PAGE]]);
	});

	it("asks again when the host did not answer", async () => {
		vi.mocked(invoke).mockRejectedValueOnce(new Error("offline"));
		expect(await pageFile(page())).toBeUndefined();
		expect((await pageFile(page()))?.size).toBe(1234);
	});

	it("adds up the sizes of an archive's parts", async () => {
		files[PART] = { name: "game.part2.rar", size: 50, estimated: true };
		const split = page({ parts: [PART], extract: {} });
		expect(await pageFile(split)).toEqual({
			name: "game.zip",
			size: 1284,
			estimated: true,
		});
		expect(asked).toEqual([[PAGE], [PART]]);
		// A part whose size is not known leaves the whole unknown
		const unknown = page({ parts: [PART, OTHER], extract: {} });
		expect((await pageFile(unknown))?.size).toBeUndefined();
	});

	it("leaves the parts alone when the first page gives no size", async () => {
		const split = page({ url: OTHER, parts: [PART], extract: {} });
		expect(await pageFile(split)).toBeUndefined();
		expect(asked).toEqual([[OTHER]]);
	});
});

describe("pageFileName", () => {
	it("prefers the name its path gives over the host's", async () => {
		expect(pageFileName(page())).toBeUndefined();
		await findPageName(page());
		expect(pageFileName(page())).toBe("game.zip");
		expect(pageFileName(page({ path: "bin/mine.zip" }))).toBe("mine.zip");
		// A folder, or one to extract into, doesn't name it
		expect(pageFileName(page({ path: "bin/" }))).toBe("game.zip");
		expect(pageFileName(page({ path: "bin", extract: {} }))).toBe("game.zip");
	});

	it("is looked up only when the file is saved under it, and once", async () => {
		await findPageName(page({ path: "bin/mod.dll" }));
		await findPageName(page({ extract: {} }));
		expect(asked).toEqual([]);
		await findPageName(page({ url: OTHER }));
		await findPageName(page({ url: OTHER, path: "bin/" }));
		expect(asked).toEqual([[OTHER]]);
		// The install dialog may ask again, and the download then does not
		await pageFile(page({ url: OTHER }));
		await findPageName(page({ url: OTHER }));
		expect(asked).toEqual([[OTHER], [OTHER]]);
	});

	it("is read from a FileDitch address, without asking", async () => {
		const ditch = (rest: string) =>
			page({ url: `https://itsfileditchfiles.st/${rest}` });
		const named = ditch("alpha1/0123456789abcdef0123/Game%20v1.0.rar");
		expect(pageFileName(named)).toBe("Game v1.0.rar");
		await findPageName(named);
		expect(asked).toEqual([]);
		// Never a path, and only on an address of that form
		expect(pageFileName(ditch("alpha1/0123/..%2Fevil.dll"))).toBeUndefined();
		expect(pageFileName(ditch("alpha1/0123/..%20."))).toBeUndefined();
		expect(pageFileName(ditch("alpha1/0123/a%3Ab.rar"))).toBeUndefined();
		expect(pageFileName(ditch("alpha1/0123/game.rar%20"))).toBeUndefined();
		expect(pageFileName(ditch("alpha1/0123/%E0%A4%A"))).toBeUndefined();
		expect(pageFileName(ditch("alpha1/game.rar"))).toBeUndefined();
		expect(
			pageFileName(page({ url: "https://example.com/a/b/game.rar" })),
		).toBeUndefined();
	});

	it("is looked up to find the file in a map of checksums", async () => {
		const map = { "game.zip": "0".repeat(64) };
		expect(await scopedChecksums([page({ resolvedChecksum: map })])).toEqual([
			"game.zip",
		]);
	});
});

describe("fetching a registry", () => {
	it("asks no host about its pages", async () => {
		const registry: RegistryDetails = registrySchema.parse({
			id: "many",
			name: "Many",
			description: "",
			version: "1",
			apps: [],
		});
		const instances = Array.from({ length: 100 }, (_, index) => ({
			version: `${index}`,
			tasks: [page({ url: `${PAGE}${index}`, parts: [PART] })],
		}));
		registry.apps = [{ id: "game", instances }] as never;
		await resolveChecksums(registry, null, true);
		expect(asked).toEqual([]);
	});
});
