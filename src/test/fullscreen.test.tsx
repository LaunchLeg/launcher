// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

const setFullscreen = "plugin:window|set_fullscreen";
const COLUMNS = 3;

// A layout for the covers: three in a row, 100px apart, in a tall window
beforeEach(() => {
	const style = window.getComputedStyle.bind(window);
	vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
		element.classList.contains("grid")
			? ({
					gridTemplateColumns: Array(COLUMNS).fill("100px").join(" "),
					rowGap: "0px",
				} as CSSStyleDeclaration)
			: style(element),
	);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const cell = this.closest<HTMLElement>("[data-index]");
			if (this === document.documentElement)
				return new DOMRect(0, 0, innerWidth, innerHeight);
			if (!cell) return new DOMRect(0, 0, 100, 100);
			const at = Number(cell.dataset.index);
			return new DOMRect(
				(at % COLUMNS) * 100,
				100 + Math.floor(at / COLUMNS) * 100,
				90,
				90,
			);
		},
	);
	vi.spyOn(Element.prototype, "checkVisibility").mockImplementation(function (
		this: Element,
	) {
		return !this.closest("dialog:not([open])");
	});
});
afterEach(() => {
	vi.restoreAllMocks();
});

const named = (names: string[], prefix = "") =>
	names.map((name) => ({
		...games.apps[0],
		id: prefix + name.toLowerCase(),
		name,
	}));
const focused = () => document.activeElement?.getAttribute("aria-label");
const second = (names: string[]) => ({
	"C:\\Config\\registries\\second\\registry.json": {
		...games,
		id: "second",
		name: "Second",
		url: "https://second.example/registry.json",
		apps: named(names, "second."),
	},
});
const offline = {
	fetch_registry: () => {
		throw "errors.fetch_registry.failed";
	},
};

test("fills the screen with the library, and starts a game in two presses", async () => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
		commands: { start_game: () => "native" },
	});
	await user.click(await screen.findByRole("button", { name: "More" }));
	await user.click(
		await screen.findByRole("menuitem", { name: /^Full screen/ }),
	);
	const cover = await screen.findByRole("link", { name: /^Alpha, / });
	await waitFor(() => expect(document.activeElement).toBe(cover));
	await waitFor(() =>
		expect(backend.callsOf(setFullscreen).at(-1)).toMatchObject({
			value: true,
		}),
	);
	// Both the controller's and the keyboard's, until one is used
	const buttons = within(screen.getByRole("list", { name: "Buttons" }));
	for (const name of ["A", "Enter", "B", "Esc", "LB", "RB", "Q", "E"])
		expect(buttons.getByText(name)).toBeTruthy();

	await user.keyboard("{Enter}");
	const launch = await screen.findByRole("button", { name: "Launch" });
	await waitFor(() => expect(document.activeElement).toBe(launch));
	// Nothing but the main button
	expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
	await user.keyboard("{Enter}");
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(window.location.pathname).toMatch(/^\/fullscreen\/alpha/);
	// Still the same screen: the window isn't filled again
	expect(backend.callsOf(setFullscreen)).toHaveLength(1);

	await user.keyboard("{F11}");
	await waitFor(() => expect(window.location.pathname).toBe("/library"));
	expect(backend.callsOf(setFullscreen).at(-1)).toMatchObject({ value: false });
});

test("the keyboard goes through the grid, the lists and back", async () => {
	const { screen, user } = await renderApp("/fullscreen", {
		registry: {
			...games,
			apps: named(["A1", "A2", "A3", "B1", "B2", "B3"]),
		},
	});
	await screen.findByRole("button", { name: "Library" });
	await user.keyboard("e");
	await waitFor(() => expect(focused()).toMatch(/^A1, /));
	await user.keyboard("{ArrowRight}{ArrowDown}");
	expect(focused()).toMatch(/^B2, /);
	await user.keyboard("{ArrowLeft}{ArrowUp}");
	expect(focused()).toMatch(/^A1, /);

	await user.keyboard("/b3{Enter}");
	await waitFor(() => expect(focused()).toMatch(/^B3, /));
	expect(screen.queryByRole("link", { name: /^A1, / })).toBeNull();
	await user.keyboard("{Enter}");
	expect(await screen.findByRole("button", { name: "Install" })).toBeTruthy();
	await user.keyboard("{Escape}");
	await waitFor(() => expect(focused()).toMatch(/^B3, /));
	await user.keyboard("{Escape}");
	await waitFor(() => expect(window.location.pathname).toBe("/library"));
});

test("a game of two registries is one cover, and its page picks one", async () => {
	const { screen, user } = await renderApp("/fullscreen", {
		registry: { ...games, apps: named(["Alpha", "Beta"]) },
		files: { ...installed("alpha"), ...second(["Alpha", "Beta"]) },
		commands: offline,
	});
	await screen.findByRole("link", { name: /^Alpha, / });
	await user.click(screen.getByRole("button", { name: "More games" }));
	expect(
		await screen.findByRole("link", { name: /^Beta, .* 2 registries$/ }),
	).toBeTruthy();
	// In the library, whichever registry it is from
	expect(screen.queryByRole("link", { name: /^Alpha, / })).toBeNull();

	await user.click(screen.getByRole("link", { name: /^Beta, / }));
	await user.click(
		await screen.findByRole("button", { name: "Change version" }),
	);
	await user.click(
		within(screen.getByRole("region", { name: /^Second/ })).getByRole("link"),
	);
	await waitFor(() =>
		expect(window.location.pathname).toBe("/fullscreen/second.beta/main"),
	);

	// An installed one is there to be played
	await user.keyboard("{Escape}q");
	await user.click(await screen.findByRole("link", { name: /^Alpha, / }));
	expect(await screen.findByRole("button", { name: "Launch" })).toBeTruthy();
	// With its other versions still a button away
	await user.click(screen.getByRole("button", { name: "Change version" }));
	expect(
		within(screen.getByRole("dialog", { name: "Versions" })).getByRole("link", {
			current: true,
		}).textContent,
	).toContain("Installed");
});

test("its settings apply at once and are kept", async () => {
	const { screen, user } = await renderApp("/fullscreen", {
		registry: games,
		files: installed("alpha"),
	});
	await screen.findByRole("link", { name: /^Alpha, / });
	await user.click(
		screen.getByRole("button", { name: "Full screen settings" }),
	);
	const buttons = await screen.findByRole("combobox", {
		name: /^Controller buttons/,
	});
	await user.click(buttons);
	await user.click(screen.getByRole("option", { name: "PlayStation" }));
	expect(
		within(
			screen.getByRole("list", { name: "Buttons", hidden: true }),
		).getByText("L1"),
	).toBeTruthy();
	await user.click(
		screen.getByRole("switch", { name: /^Open in full screen/ }),
	);
	const { getFullscreenSettings } = await import(
		"#lib/settings/preferences.js"
	);
	await waitFor(async () =>
		expect(await getFullscreenSettings()).toMatchObject({
			buttons: "playstation",
			start: true,
		}),
	);
});

test("the buttons shown are of what was used last", async () => {
	const pad = {
		id: "DualSense (Vendor: 054c)",
		connected: true,
		mapping: "standard",
		buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
		axes: [0, 0, 0, 0],
	};
	const { screen, user } = await renderApp("/fullscreen", {
		registry: games,
		files: { ...installed("alpha"), ...installed("beta") },
	});
	await screen.findByRole("link", { name: /^Alpha, / });
	const buttons = within(screen.getByRole("list", { name: "Buttons" }));
	await user.keyboard("{ArrowRight}");
	expect(buttons.getByText("Enter")).toBeTruthy();
	expect(buttons.queryByText("A")).toBeNull();

	vi.spyOn(document, "hasFocus").mockReturnValue(true);
	Object.defineProperty(navigator, "getGamepads", {
		configurable: true,
		value: () => [pad],
	});
	try {
		window.dispatchEvent(new Event("gamepadconnected"));
		// Connected is not used yet
		expect(buttons.getByText("Enter")).toBeTruthy();
		await new Promise((resolve) => setTimeout(resolve, 100));
		pad.buttons[14] = { pressed: true };
		expect(await buttons.findByText("L1")).toBeTruthy();
		expect(buttons.queryByText("Enter")).toBeNull();
		pad.buttons[14] = { pressed: false };
		await user.keyboard("{ArrowRight}");
		await waitFor(() => expect(buttons.queryByText("L1")).toBeNull());
	} finally {
		Reflect.deleteProperty(navigator, "getGamepads");
	}
});

test("a download starts with Pause at hand, not Cancel", async () => {
	const { screen, user } = await renderApp("/fullscreen/alpha/main", {
		registry: games,
		commands: {
			check_disk_space: () => ({
				totalBytes: 1e12,
				availableBytes: 4e11,
				usedBytes: 6e11,
			}),
			probe_download_size: () => ({ download: 1, disk: 1, estimated: false }),
			download_file: () => new Promise(() => {}),
		},
	});
	await user.click(await screen.findByRole("button", { name: "Install" }));
	const dialog = within(await screen.findByRole("dialog"));
	await user.click(await dialog.findByRole("button", { name: "Download" }));

	const pause = await screen.findByRole("button", { name: "Pause" });
	await waitFor(() => expect(document.activeElement).toBe(pause));
	expect(screen.getByRole("progressbar")).toBeTruthy();
	// Nothing there leaves the full screen but its own button
	expect(
		screen
			.getAllByRole("link")
			.map((link) => link.getAttribute("href"))
			.filter((href) => !href?.startsWith("/fullscreen")),
	).toEqual(["/library"]);
});
