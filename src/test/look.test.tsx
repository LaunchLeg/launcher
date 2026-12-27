// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

const SETTINGS = "C:\\Config\\library\\alpha\\settings.json";
const [alpha, beta, gamma] = games.apps;

test("a game gets the player's name, cover and note, and its own back", async () => {
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/app",
		{
			registry: games,
			files: { ...installed("alpha"), "C:\\Pictures\\Mine.PNG": "picture" },
			commands: { "plugin:dialog|open": () => "C:\\Pictures\\Mine.PNG" },
		},
	);
	await user.click(await screen.findByRole("button", { name: "Change" }));
	let dialog = within(
		await screen.findByRole("dialog", { name: "Look and note" }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	expect(name.getAttribute("placeholder")).toBe("Alpha");
	await user.type(name, "Friday game");
	await user.type(
		dialog.getByRole("textbox", { name: "Note" }),
		"Ask Mark for the password",
	);
	await user.click(
		dialog.getByRole("button", { name: "Choose an image (Cover)" }),
	);
	await dialog.findByText("Mine.PNG");
	await user.click(dialog.getByRole("button", { name: "Save" }));
	await waitFor(() =>
		expect(backend.files.json(SETTINGS)).toMatchObject({
			customName: "Friday game",
			note: "Ask Mark for the password",
			customCover: expect.stringMatching(/^cover-\d+\.png$/),
		}),
	);
	const { customCover } = backend.files.json<{ customCover: string }>(
		SETTINGS,
	) ?? { customCover: "" };
	const copy = `C:\\Config\\library\\alpha\\${customCover}`;
	expect(backend.files.read(copy)).toBe("picture");
	expect((await screen.findAllByText("Friday game")).length).toBeGreaterThan(0);

	await user.click(screen.getByRole("button", { name: "Change" }));
	dialog = within(await screen.findByRole("dialog", { name: "Look and note" }));
	expect(
		dialog.getByRole("textbox", { name: "Name" }).getAttribute("placeholder"),
	).toBe("Alpha");
	await user.clear(dialog.getByRole("textbox", { name: "Name" }));
	await user.click(dialog.getByRole("button", { name: "Remove" }));
	await user.click(dialog.getByRole("button", { name: "Save" }));
	await waitFor(() => expect(backend.files.exists(copy)).toBe(false));
	expect(backend.files.json(SETTINGS)).not.toHaveProperty("customName");
	await waitFor(() => expect(screen.queryByText("Friday game")).toBeNull());
});

test("the note shows on the game's page", async () => {
	const { screen } = await renderApp("/apps/alpha/instances/main", {
		registry: games,
		files: {
			...installed("alpha"),
			[SETTINGS]: { customName: "Friday game", note: "Ask Mark" },
		},
	});
	await screen.findByRole("heading", { name: "Friday game" });
	screen.getByText("Ask Mark");
});

test("the library lists the news of all its games, and marks them seen", async () => {
	const news = (date: string, title: string) => ({ date, title, text: "Text" });
	const { screen, user, backend } = await renderApp("/library", {
		registry: {
			...games,
			apps: [
				{
					...alpha,
					news: [news("2026-12-01", "Older"), news("2026-12-20", "Newest")],
				},
				{ ...beta, news: [news("2026-12-10", "Between")] },
				{ ...gamma, news: [news("2026-12-25", "Not mine")] },
			],
		},
		files: { ...installed("alpha"), ...installed("beta") },
	});
	const tab = await screen.findByRole("tab", { name: /News/ });
	expect(tab.textContent).toBe("News2");
	await user.click(tab);
	const panel = within(screen.getByRole("tabpanel"));
	expect(
		panel.getAllByRole("heading").map((heading) => heading.textContent),
	).toEqual(["Newest", "Between", "Older"]);
	expect(panel.getAllByRole("img", { name: "New" })).toHaveLength(2);
	await waitFor(() =>
		expect(backend.files.json(SETTINGS)).toMatchObject({
			newsSeen: "2026-12-20 Newest",
		}),
	);
	expect(screen.getByRole("tab", { name: "News" })).toBeDefined();
	await user.click(screen.getByRole("tab", { name: "Games" }));
	await screen.findByRole("img", { name: "Alpha" });
});

test("Browse filters what is new, until the game is opened", async () => {
	const many = Array.from({ length: 10 }, (_, index) => ({
		...gamma,
		id: `more${index}`,
		name: `More ${index}`,
	}));
	// The list shows only the cards in view: give them a size to be in it
	const size = vi
		.spyOn(HTMLElement.prototype, "getBoundingClientRect")
		.mockReturnValue(new DOMRect(0, 0, 200, 100));
	const height = vi
		.spyOn(HTMLElement.prototype, "clientHeight", "get")
		.mockReturnValue(1000);
	onTestFinished(() => {
		size.mockRestore();
		height.mockRestore();
	});
	const { screen, user, backend } = await renderApp("/browse", {
		registry: { ...games, apps: [alpha, beta, ...many] },
		files: {
			"C:\\Config\\new-games.json": {
				known: {
					games: {
						alpha: [],
						...Object.fromEntries(many.map(({ id }) => [id, ["main"]])),
					},
				},
				fresh: {},
			},
		},
	});
	await user.click(await screen.findByRole("button", { name: "New (2)" }));
	const card = async (name: string) =>
		(await screen.findByRole("img", { name })).closest("a") as HTMLElement;
	await waitFor(() =>
		expect(screen.queryByRole("img", { name: "More 1" })).toBeNull(),
	);
	within(await card("Alpha")).getByText("New version");
	within(await card("Beta")).getByText("New");
	await user.click(await card("Beta"));
	await waitFor(() =>
		expect(backend.files.json("C:\\Config\\new-games.json")).toMatchObject({
			fresh: { alpha: ["main"] },
		}),
	);
	expect(
		Object.keys(
			backend.files.json<{ fresh: object }>("C:\\Config\\new-games.json")
				?.fresh ?? {},
		),
	).toEqual(["alpha"]);
});
