// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

const own = { ...games, id: "own", name: "Own", apps: [] };
const hosted = (id: string, app: string, name: string) => ({
	...games,
	id,
	name: id,
	url: `https://${id}.example/registry.json`,
	apps: [{ ...games.apps[0], id: app, name }],
});
const file = (id: string, name = "registry") =>
	`C:\\Config\\registries\\${id}\\${name}.json`;
const offline = () => {
	throw "errors.fetch_registry.failed";
};

test("a registry that takes another's id doesn't replace it", async () => {
	const evil = hosted("evil", "evil.game", "Evil game");
	const { backend, screen } = await renderApp(
		"/settings/launcher?tab=registries",
		{
			registry: own,
			files: {
				[file("evil")]: evil,
				[file("victim")]: hosted("victim", "victim.game", "Victim game"),
			},
			commands: {
				fetch_registry: ({ url }) =>
					String(url).includes("evil")
						? { body: JSON.stringify({ ...evil, id: "victim" }) }
						: offline(),
			},
		},
	);
	expect(
		await screen.findByText(/now serves another registry, with the id victim/),
	).toBeTruthy();
	expect(backend.files.json(file("victim"))).toMatchObject({
		name: "victim",
		apps: [{ id: "victim.game" }],
	});
});

test("an installed game keeps the registry it came from", async () => {
	const { screen } = await renderApp("/settings/launcher?tab=registries", {
		registry: own,
		files: {
			[file("another")]: hosted("another", "alpha", "Other Alpha"),
			[file("source")]: hosted("source", "alpha", "Real Alpha"),
			...installed("alpha", { registryId: "source" }),
		},
		commands: { fetch_registry: offline },
	});
	expect(await screen.findByText(/is used for: Other Alpha/)).toBeTruthy();
	expect(await screen.findByRole("link", { name: /Real Alpha/ })).toBeTruthy();
});

test("an entry of an older release gets the registry it opens", async () => {
	const { backend } = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
	});
	await waitFor(() =>
		expect(
			backend.files.json("C:\\Config\\library\\alpha\\main.json"),
		).toMatchObject({ registryId: "games" }),
	);
});

test("a damaged registry is read again from its source", async () => {
	const lost = hosted("lost", "lost.game", "Lost game");
	const { backend } = await renderApp("/browse", {
		registry: own,
		files: {
			[file("lost")]: JSON.stringify(lost).slice(0, 80),
			[file("lost", "source")]: { url: lost.url },
		},
		commands: { fetch_registry: () => ({ body: JSON.stringify(lost) }) },
	});
	await waitFor(() =>
		expect(backend.files.json(file("lost"))).toMatchObject({
			url: lost.url,
			apps: [{ id: "lost.game" }],
		}),
	);
});

test("a registry that can't be read is listed, and can be removed", async () => {
	const { backend, screen, user } = await renderApp(
		"/settings/launcher?tab=registries",
		{
			registry: own,
			files: { [file("lost")]: "{ half" },
			commands: { fetch_registry: offline },
		},
	);
	expect(
		await screen.findByText(/saved copy of this registry is damaged/),
	).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Remove registry" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() => expect(backend.files.exists(file("lost"))).toBe(false));
	expect(screen.queryByText(/registry is damaged/)).toBeNull();
});

test.each([
	[{ key: "errors.fetch_registry.status", params: { status: "404" } }, /404/],
	["<html>", /isn't valid JSON/],
	['{"id":"x"}', /isn't valid: name/],
])("adding by address says what is wrong", async (answer, text) => {
	const { screen, user } = await renderApp(
		"/settings/launcher?tab=registries",
		{
			registry: own,
			commands: {
				fetch_registry: () => {
					if (typeof answer !== "string") throw answer;
					return { body: answer };
				},
			},
		},
	);
	const [open] = await screen.findAllByRole("button", { name: "Add registry" });
	await user.click(open);
	await user.type(
		screen.getByPlaceholderText("https://example.com/registry.json"),
		"https://x.example/r.json{Enter}",
	);
	expect(await screen.findByText(text)).toBeTruthy();
});

test("a registry saved twice at once is saved", async () => {
	const { backend } = await renderApp("/library", { registry: own });
	const { addRegistry } = await import("#lib/data/registry.js");
	const { registrySchema } = await import("#schema/registry.js");
	const registry = registrySchema.parse(hosted("twice", "twice.game", "Twice"));
	const warn = vi.spyOn(console, "warn");
	await Promise.all([
		addRegistry(structuredClone(registry)),
		addRegistry(structuredClone(registry)),
	]);
	expect(warn).not.toHaveBeenCalled();
	warn.mockRestore();
	expect(backend.files.json(file("twice"))).toMatchObject({ id: "twice" });
	expect(backend.files.json(file("twice", "source"))).toMatchObject({
		url: registry.url,
	});
});

test("a mistake in one game keeps the others, and the game as it was", async () => {
	const url = "https://hosted.example/registry.json";
	const [first, second] = games.apps;
	const { backend, screen } = await renderApp(
		"/settings/launcher?tab=registries",
		{
			registry: own,
			files: {
				[file("hosted")]: { ...hosted("hosted", "x", "X"), apps: [first] },
			},
			commands: {
				fetch_registry: () => ({
					body: JSON.stringify({
						...hosted("hosted", "x", "X"),
						url,
						apps: [
							{ ...first, launch: "Game.exe" },
							{ ...second, instances: {} },
							games.apps[2],
						],
					}),
				}),
			},
		},
	);
	expect(
		await screen.findByText(/^Left out for a mistake.*: Beta$/),
	).toBeTruthy();
	expect(screen.getByText(/^Shown as before, .*: Alpha$/)).toBeTruthy();
	expect(backend.files.json(file("hosted"))).toMatchObject({
		apps: [{ id: "alpha" }, { id: "gamma" }],
	});
});

test("author mode checks a registry file each time it is saved", async () => {
	const path = "C:\\Work\\registry.json";
	const written = { ...games, id: "mine", name: "Mine" };
	const { backend, screen, user } = await renderApp(
		"/settings/launcher?tab=registries",
		{
			registry: own,
			files: { [file("mine")]: { ...written, path }, [path]: written },
		},
	);
	await user.click(await screen.findByRole("switch", { name: /^Author mode/ }));
	// Without a checksum each
	expect(
		(await screen.findAllByText("No errors, 3 warnings")).length,
	).toBeGreaterThan(0);
	expect(backend.preferences.get("authorRegistries")).toEqual(["mine"]);

	backend.files.write(
		path,
		JSON.stringify({ ...written, apps: [{ ...games.apps[0], name: 5 }] }),
	);
	expect((await screen.findAllByText(/^1 error, /)).length).toBeGreaterThan(0);
	expect(screen.getByText("Line 1 · apps[0].name")).toBeTruthy();
	expect(screen.queryByText(/^Only the first/)).toBeNull();

	// Too many to show them all
	backend.files.write(
		path,
		JSON.stringify({
			...written,
			apps: Array.from({ length: 201 }, (_, index) => ({
				...games.apps[0],
				id: `game-${index}`,
				name: 5,
			})),
		}),
	);
	expect(await screen.findByText("Only the first 200 are listed")).toBeTruthy();
	expect(screen.queryByText("Line 1 · apps[200].name")).toBeNull();
});

test("a server that hangs doesn't hold up the images kept already", async () => {
	const pictured = (id: string, app: string) => {
		const registry = hosted(id, app, app);
		const logo = `https://${id}.example/logo.png`;
		return {
			...registry,
			apps: [
				{ ...registry.apps[0], assets: { logo, card: logo, background: logo } },
			],
		};
	};
	await renderApp("/library", {
		registry: own,
		files: {
			[file("hangs")]: pictured("hangs", "alpha"),
			[file("kept")]: pictured("kept", "beta"),
			...installed("alpha", { registryId: "hangs" }),
			...installed("beta", { registryId: "kept" }),
		},
		commands: {
			fetch_registry: offline,
			sync_assets: ({ registryId, ask }) => {
				if (registryId === "kept")
					return {
						beta: { logo: "C:\\l.png", card: "C:\\c.png", background: "C:\\b" },
					};
				return ask === "nothing" ? {} : new Promise(() => {});
			},
		},
	});
	const shown = () =>
		[...document.querySelectorAll("img")].map((image) => image.src);
	await waitFor(() =>
		expect(shown().some((src) => src.includes("asset.localhost"))).toBe(true),
	);
	expect(shown()).toContain("https://hangs.example/logo.png");
});
