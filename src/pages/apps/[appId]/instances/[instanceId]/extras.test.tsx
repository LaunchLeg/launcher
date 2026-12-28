// @vitest-environment happy-dom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";
import { dayKey } from "#lib/library/playtime.js";

const [alpha, ...others] = games.apps;
const registry = {
	...games,
	apps: [
		{
			...alpha,
			screenshots: ["https://example.com/1.webp", "https://example.com/2.webp"],
			news: [
				{ title: "Older", date: "2026-01-01" },
				{
					title: "Newer",
					date: "2026-12-01",
					text: "All new",
					version: "main",
				},
			],
		},
		...others,
	],
};
const SETTINGS = "C:\\Config\\library\\alpha\\settings.json";
const page = "/apps/alpha/instances/main";

test("marks news until they are opened", async () => {
	const { screen, user, backend } = await renderApp(page, { registry });
	await user.click(
		await screen.findByRole("button", { name: "News (unread)" }),
	);
	const dialog = await screen.findByRole("dialog", { name: "News" });
	expect(
		within(dialog)
			.getAllByRole("heading", { level: 3 })
			.map((heading) => heading.textContent),
	).toEqual(["Newer", "Older"]);
	await waitFor(() =>
		expect(backend.files.json(SETTINGS)).toEqual({
			newsSeen: "2026-12-01 Newer",
		}),
	);
	expect(screen.queryByRole("button", { name: "News (unread)" })).toBeNull();
});

test("goes through the screenshots", async () => {
	const { screen, user } = await renderApp(page, { registry });
	await user.click(await screen.findByRole("button", { name: "Screenshots" }));
	const dialog = await screen.findByRole("dialog", { name: "Screenshots" });
	const source = () => within(dialog).getByRole("img").getAttribute("src");
	expect(source()).toBe("https://example.com/1.webp");
	await user.click(within(dialog).getByRole("button", { name: "Next" }));
	expect(source()).toBe("https://example.com/2.webp");
	await user.click(within(dialog).getByRole("button", { name: "Next" }));
	expect(source()).toBe("https://example.com/1.webp");
});

test("shows small copies of large screenshots, and the picture without one", async () => {
	const shot = "https://shared.akamai.steamstatic.com/apps/1/ss_ab12.jpg";
	const { screen } = await renderApp(page, {
		registry: {
			...games,
			apps: [{ ...alpha, screenshots: [shot] }, ...others],
		},
	});
	const card = await screen.findByRole("button", { name: "Screenshots" });
	const image = () =>
		card.parentElement?.querySelector<HTMLImageElement>('img[src*="ss_ab12"]');
	expect(image()?.src).toContain("ss_ab12.600x338.jpg");
	fireEvent.error(image() as HTMLImageElement);
	expect(image()?.src).toBe(shot);
	fireEvent.error(image() as HTMLImageElement);
	expect(image()).toBeNull();
});

const DESCRIPTION = "Row a boat. Then row it back.";

test("tells about a game that isn't installed", async () => {
	const { screen, user } = await renderApp(page, {
		registry: {
			...games,
			apps: [
				{
					...alpha,
					description: DESCRIPTION,
					links: { website: "https://example.com" },
					instances: [
						{ ...alpha.instances[0], size: 2 * 1024 ** 3 },
						{ ...alpha.instances[0], version: "beta", name: "Beta" },
					],
				},
				...others,
			],
		},
	});
	const details = within(
		await screen.findByRole("region", { name: "About the game" }),
	);
	screen.getByText(DESCRIPTION);
	details.getByText("Windows");
	details.getByText("2.00 GB");
	// Nothing says there are mods
	expect(details.queryByText("Mods")).toBeNull();

	await user.click(screen.getByRole("combobox", { name: "Pick a version" }));
	await user.click(await screen.findByRole("option", { name: "Beta (beta)" }));
	expect(window.location.pathname).toBe("/apps/alpha/instances/beta");
});

test("tells the same about a game that is installed", async () => {
	const { screen } = await renderApp(page, {
		registry: {
			...games,
			apps: [{ ...alpha, description: DESCRIPTION }, ...others],
		},
		files: installed("alpha"),
	});
	const details = within(
		await screen.findByRole("region", { name: "About the game" }),
	);
	screen.getByText(DESCRIPTION);
	await details.findByRole("button", { name: "Open folder" });
	// What it would bring is for before
	expect(details.queryByText("System")).toBeNull();
	expect(screen.queryByRole("combobox", { name: "Pick a version" })).toBeNull();
});

test("shows more of a long description when asked", async () => {
	// happy-dom lays nothing out: as if it had more lines than are shown
	const height = vi
		.spyOn(HTMLElement.prototype, "scrollHeight", "get")
		.mockReturnValue(100);
	const { screen, user } = await renderApp(page, {
		registry: {
			...games,
			apps: [{ ...alpha, description: DESCRIPTION }, ...others],
		},
	});
	await user.click(await screen.findByRole("button", { name: "Show more" }));
	expect(screen.getByText(DESCRIPTION).className).not.toContain("clamp");
	await user.click(screen.getByRole("button", { name: "Show less" }));
	expect(screen.getByText(DESCRIPTION).className).toContain("clamp");
	height.mockRestore();
});

test("has no cards for what the registry doesn't give", async () => {
	const { screen } = await renderApp(page, { registry: games });
	await screen.findByRole("heading", { name: "Alpha" });
	expect(screen.queryByRole("button", { name: /News|Screenshots/ })).toBeNull();
});

test("shows the days played, of one game and of all", async () => {
	const files = {
		...installed("alpha"),
		...installed("beta"),
		[SETTINGS]: {
			playtime: {
				main: {
					seconds: 9000,
					launches: 2,
					days: { [dayKey(new Date())]: 7200 },
				},
			},
		},
		"C:\\Config\\library\\beta\\settings.json": {
			playtime: {
				main: {
					seconds: 3600,
					launches: 1,
					days: { [dayKey(new Date())]: 3600 },
				},
			},
		},
	};
	const one = await renderApp(page, { registry, files });
	await one.user.click(
		await one.screen.findByRole("button", {
			name: /^Activity: .*Show play history/,
		}),
	);
	const game = await one.screen.findByRole("dialog", { name: "Play history" });
	expect(within(game).getAllByText("2 hr").length).toBe(2);
	expect(within(game).getByText("2.5 hr")).toBeTruthy();

	const all = await renderApp("/library", { registry, files });
	await all.user.click(await all.screen.findByRole("button", { name: "More" }));
	await all.user.click(
		await all.screen.findByRole("menuitem", { name: "Play history" }),
	);
	const library = await all.screen.findByRole("dialog", {
		name: "Play history",
	});
	expect(within(library).getAllByText("3 hr").length).toBe(2);
	expect(within(library).getByText("Beta")).toBeTruthy();
});

test("arranges the cards for every game", async () => {
	const files = { ...installed("alpha") };
	const { screen, user, backend } = await renderApp(page, { registry, files });
	const cards = await screen.findByRole("region", { name: "About the game" });
	const shown = () =>
		within(cards)
			.getAllByRole("button", { name: /^Hide / })
			.map((button) => button.getAttribute("aria-label"));
	const saved = () =>
		backend.preferences.get("instanceCards") as
			| { id: string; width: number; hidden?: boolean }[]
			| undefined;
	expect(within(cards).queryByRole("button", { name: /^Hide / })).toBeNull();

	await user.click(screen.getByRole("button", { name: "More" }));
	await user.click(screen.getByRole("menuitem", { name: "Customize cards" }));
	// The ones this game has nothing for too
	expect(shown()).toHaveLength(6);
	within(cards)
		.getByRole("button", { name: /^Move News/ })
		.focus();
	await user.keyboard("{ArrowLeft}{Shift>}{ArrowRight}{/Shift}");
	await user.click(within(cards).getByRole("button", { name: "Hide Mods" }));
	expect(shown()).toHaveLength(5);
	expect(within(cards).getByRole("button", { name: "Show Mods" })).toBeTruthy();
	await user.click(within(cards).getByRole("button", { name: "Done" }));
	expect(within(cards).queryByRole("button", { name: /^Hide / })).toBeNull();
	await waitFor(() => {
		expect(saved()?.findIndex(({ id }) => id === "news")).toBe(2);
		expect(saved()?.find(({ id }) => id === "news")?.width).toBe(3);
		expect(saved()?.find(({ id }) => id === "mods")?.hidden).toBe(true);
	});
});
