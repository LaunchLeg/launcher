import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { bytesToSize, eachLimited, percentText } = await import(
	"#lib/core/utils.js"
);
const { changeLanguage } = await import("#lib/core/i18n.js");

describe("eachLimited", () => {
	it("runs every item, at most so many at a time", async () => {
		let running = 0;
		let most = 0;
		const done: number[] = [];
		await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
			most = Math.max(most, ++running);
			await new Promise((resolve) => setTimeout(resolve));
			running--;
			done.push(item);
		});
		expect(most).toBe(3);
		expect(done.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});
});

describe("bytesToSize", () => {
	it("writes numbers and labels as the language in use does", async () => {
		const size = 298.02 * 1024 ** 3;
		expect(bytesToSize(size)).toBe("298.02 GB");
		expect(bytesToSize(512)).toBe("512 B");
		expect(percentText(42.46)).toBe("42.5%");
		await changeLanguage("pl");
		expect(bytesToSize(size)).toBe("298,02 GB");
		expect(bytesToSize(1023 * 1024)).toBe("1023,00 KB");
		await changeLanguage("ru");
		expect(bytesToSize(size)).toBe("298,02 ГБ");
		expect(bytesToSize(Number.NaN)).toBe("0 Б");
		await changeLanguage("en");
	});
});
