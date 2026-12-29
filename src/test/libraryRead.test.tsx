// @vitest-environment happy-dom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mockBackend } from "#/test/backend.js";
import { installed } from "#/test/games.js";

/* A library some of which can't be read at the start */

const SETTINGS = "C:\\Config\\library\\alpha\\settings.json";

beforeEach(() => {
	vi.resetModules();
	vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const load = async (backend: ReturnType<typeof mockBackend>) => {
	const { LibraryProvider, useLibrary } = await import(
		"#components/providers/library.js"
	);
	const { result } = renderHook(useLibrary, { wrapper: LibraryProvider });
	await waitFor(() => expect(result.current.loading).toBe(false));
	return { library: () => result.current, backend };
};

/** The game's settings can't be read until `unlock`. */
const withLockedSettings = async () => {
	const backend = mockBackend({
		files: {
			...installed("alpha"),
			[SETTINGS]: { note: "mine", playtime: { main: { seconds: 60 } } },
		},
	});
	let locked = true;
	backend.on("plugin:fs|read_text_file", ({ path }) => {
		if (locked && String(path).endsWith("settings.json")) throw "locked";
		return [...new TextEncoder().encode(backend.files.read(String(path)))];
	});
	return {
		...(await load(backend)),
		unlock: () => {
			locked = false;
		},
	};
};

test("adds play time to settings that could not be read at the start", async () => {
	const { library, backend, unlock } = await withLockedSettings();
	expect(library().entries).toHaveLength(1);
	await act(async () => {
		await expect(
			library().recordPlayed("alpha", "main", { seconds: 5 }),
		).rejects.toMatchObject({ key: "errors.library.settings_unread" });
	});
	expect(backend.files.json(SETTINGS)).toMatchObject({ note: "mine" });
	unlock();
	await act(() => library().recordPlayed("alpha", "main", { seconds: 5 }));
	expect(backend.files.json(SETTINGS)).toMatchObject({
		note: "mine",
		playtime: { main: { seconds: 65 } },
	});
});

test("does not replace a setting nobody has seen, and shows it", async () => {
	const { library, backend, unlock } = await withLockedSettings();
	unlock();
	await act(async () => {
		await expect(
			library().updateAppSettings("alpha", { note: "new" }),
		).rejects.toMatchObject({ key: "errors.library.settings_unread" });
	});
	expect(library().getAppSettings("alpha").note).toBe("mine");
	await act(() => library().updateAppSettings("alpha", { note: "new" }));
	expect(backend.files.json(SETTINGS)).toMatchObject({ note: "new" });
});

test("waits for the other games when one folder can't be read", async () => {
	const backend = mockBackend({
		files: {
			...installed("alpha"),
			...installed("beta"),
			...installed("gamma"),
		},
	});
	backend.on("plugin:fs|read_dir", async ({ path }) => {
		if (String(path).endsWith("alpha")) throw "locked";
		// The others take longer than the failure
		if (!String(path).endsWith("library"))
			await new Promise((resolve) => setTimeout(resolve, 20));
		return backend.files.list(String(path));
	});
	const { loadLibrary } = await import("#lib/data/library.js");
	const { entries, partial } = await loadLibrary();
	expect(entries.map(({ appId }) => appId).sort()).toEqual(["beta", "gamma"]);
	expect(partial).toBe(true);
});
