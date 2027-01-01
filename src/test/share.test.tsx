// @vitest-environment happy-dom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* Links to a game: made in its menu, and opened with or without its registry */

const URL = "https://example.com/r.json";
const own = { ...games, id: "own", name: "Own", apps: [] };
const hosted = { ...games, url: URL };
const file = "C:\\config\\registries\\games\\registry.json";
const offline = () => {
	throw "errors.fetch_registry.failed";
};
const served = () => ({ body: JSON.stringify(games) });
const beta = `launchleg://apps/beta?registry=${encodeURIComponent(URL)}`;

const opened = (link: string, options: Parameters<typeof renderApp>[1] = {}) =>
	renderApp("/apps", {
		registry: own,
		...options,
		commands: { take_start_link: () => [link], ...options.commands },
	});
const dialogOf = (screen: Awaited<ReturnType<typeof renderApp>>["screen"]) =>
	screen.findByRole("dialog", { name: "Open a shared game" });

test("offers a shared game's registry, then opens the game", async () => {
	const { screen, user } = await opened(beta, {
		commands: { fetch_registry: served },
	});
	const dialog = await dialogOf(screen);
	await within(dialog).findByText("Beta is in the registry Test games.");
	expect(dialog.textContent).toContain(URL);
	expect(window.location.pathname).not.toMatch(/beta/);
	await user.click(
		within(dialog).getByRole("button", { name: "Add and open" }),
	);
	await waitFor(() =>
		expect(window.location.pathname).toMatch(/^\/apps\/beta/),
	);
	expect(
		(await screen.findAllByRole("heading", { name: /Beta/ })).length,
	).toBeGreaterThan(0);
});

test("opens a game the player has without asking for its registry", async () => {
	const { backend, screen } = await opened(beta, {
		registry: games,
		commands: { fetch_registry: offline },
	});
	await waitFor(() =>
		expect(window.location.pathname).toMatch(/^\/apps\/beta/),
	);
	expect(
		screen.queryByRole("dialog", { name: "Open a shared game" }),
	).toBeNull();
	expect(backend.callsOf("fetch_registry")).toEqual([]);
});

test("says when the registry no longer has the shared game", async () => {
	const { screen } = await opened(beta.replace("beta", "gone"), {
		commands: { fetch_registry: served },
	});
	const dialog = await dialogOf(screen);
	await within(dialog).findByText(/doesn't have the shared game/);
	expect(
		within(dialog).queryByRole("button", { name: "Add and open" }),
	).toBeNull();
});

/** The link the game's menu gives, and what is said of it. */
const shared = async (url: string | undefined) => {
	const { screen, user } = await renderApp("/apps", {
		registry: own,
		files: { [file]: { ...hosted, url }, ...installed("alpha") },
		commands: { fetch_registry: offline },
	});
	const [card] = await screen.findAllByRole("link", { name: /Alpha/ });
	fireEvent.contextMenu(card, { button: 2 });
	await user.click(await screen.findByRole("menuitem", { name: "Share..." }));
	const dialog = await screen.findByRole("dialog", { name: "Share Alpha" });
	await user.click(within(dialog).getByRole("button", { name: "Copy link" }));
	await within(dialog).findByText("Copied");
	return {
		link: await navigator.clipboard.readText(),
		said: dialog.textContent,
	};
};

test("shares a game with its registry's address", async () => {
	const { link, said } = await shared(URL);
	expect(link).toBe(
		`https://launcher.example/open#apps/alpha?registry=${encodeURIComponent(URL)}`,
	);
	expect(said).toContain("don't have that registry yet");
});

test("warns of an address that may hold a key", async () => {
	expect((await shared(`${URL}?token=1`)).said).toContain("private key");
});

test("leaves out an address others can't use", async () => {
	const { link, said } = await shared("http://example.com/r.json");
	expect(link).toBe("https://launcher.example/open#apps/alpha");
	expect(said).toContain("only works for people who already have");
});
