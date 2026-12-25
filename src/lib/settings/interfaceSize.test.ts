import { beforeEach, describe, expect, it, vi } from "vitest";

const setZoom = vi.fn(async (_factor: number) => {});
const setInterfaceSize = vi.fn(async (_percent?: number) => {});
const getInterfaceSize = vi.fn(async (): Promise<number | undefined> => 125);
vi.mock("@tauri-apps/api/webview", () => ({
	getCurrentWebview: () => ({ setZoom }),
}));
vi.mock("#lib/settings/preferences.js", () => ({
	getInterfaceSize,
	setInterfaceSize,
}));

const {
	changeInterfaceSize,
	currentInterfaceSize,
	loadInterfaceSize,
	sizeForKey,
} = await import("#lib/settings/interfaceSize.js");

const key = (name: string, modifiers: object = { ctrlKey: true }) => ({
	key: name,
	ctrlKey: false,
	metaKey: false,
	altKey: false,
	...modifiers,
});

beforeEach(() => vi.clearAllMocks());

describe("interface size", () => {
	it("applies the saved size and leaves out one it doesn't have", async () => {
		getInterfaceSize.mockResolvedValueOnce(5000);
		await loadInterfaceSize();
		expect(setZoom).not.toHaveBeenCalled();
		await loadInterfaceSize();
		expect(setZoom).toHaveBeenCalledWith(1.25);
		expect(currentInterfaceSize()).toBe(125);
	});

	it("saves a change, and forgets the size at 100%", async () => {
		await changeInterfaceSize(110);
		expect(setZoom).toHaveBeenCalledWith(1.1);
		expect(setInterfaceSize).toHaveBeenLastCalledWith(110);
		await changeInterfaceSize(100);
		expect(setInterfaceSize).toHaveBeenLastCalledWith(undefined);
	});

	it("steps with Ctrl and +, - and 0, and stops at the ends", () => {
		expect(sizeForKey(key("="), 100)).toBe(110);
		expect(sizeForKey(key("+"), 150)).toBe(150);
		expect(sizeForKey(key("-"), 100)).toBe(90);
		expect(sizeForKey(key("-"), 80)).toBe(80);
		expect(sizeForKey(key("0"), 150)).toBe(100);
	});

	it("leaves other keys alone", () => {
		expect(sizeForKey(key("=", {}), 100)).toBeUndefined();
		expect(sizeForKey(key("k"), 100)).toBeUndefined();
		expect(
			sizeForKey(key("0", { ctrlKey: true, altKey: true }), 100),
		).toBeUndefined();
	});
});
