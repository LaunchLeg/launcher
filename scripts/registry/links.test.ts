import { expect, test, vi } from "vitest";
import { checkLinks, findLinks } from "./links.ts";

const registry = JSON.stringify(
	{
		$schema: "https://example.com/schema.json",
		id: "example",
		description: "Read https://example.com/about first",
		apps: [
			{
				assets: { logo: "https://img.example/logo.png", card: "/a/card.png" },
				instances: [
					{
						tasks: [
							{
								type: "download",
								source: "https",
								url: "https://files.example/game.zip",
								mirrors: ["https://mirror.example/game.zip"],
							},
							{
								type: "download",
								source: "page",
								url: "https://host.example/f/1",
								referer: "https://host.example/",
							},
						],
					},
				],
			},
		],
	},
	null,
	2,
);

test("finds the addresses, which of them are files, and where they are", () => {
	expect(findLinks(registry).map(({ url, file }) => [url, file])).toEqual([
		["https://img.example/logo.png", false],
		["https://files.example/game.zip", true],
		["https://mirror.example/game.zip", true],
		["https://host.example/f/1", false],
	]);
	const [logo] = findLinks(registry);
	expect(registry.split("\n")[logo.line - 1]).toContain("logo.png");
	expect(logo.path).toBe("apps[0].assets.logo");
});

const respond = (status: number, type = "application/zip") =>
	new Response(status === 204 ? null : "x", {
		status,
		headers: { "content-type": type },
	});

test("tells dead addresses from those it can't tell about", async () => {
	const tries: string[] = [];
	const request = vi.fn(async (url: string) => {
		tries.push(url);
		if (url.endsWith("/silent")) throw new Error("connection refused");
		if (url.endsWith("/slow-once") && tries.filter((t) => t === url).length < 2)
			throw new Error("reset");
		if (url.endsWith("/gone")) return respond(404);
		if (url.endsWith("/checked")) return respond(403);
		if (url.endsWith("/busy")) return respond(503);
		if (url.endsWith("/page")) return respond(200, "text/html; charset=utf-8");
		return respond(206);
	});
	const link = (name: string, file = true) => ({
		url: `https://files.example/${name}`,
		file,
	});
	const answers = await checkLinks(
		[
			link("game"),
			link("game"),
			link("silent"),
			link("slow-once"),
			link("gone"),
			link("checked"),
			link("busy"),
			link("page"),
		],
		request as unknown as typeof fetch,
	);
	const states = Object.fromEntries(
		[...answers].map(([url, { state }]) => [url.split("/").at(-1), state]),
	);
	expect(states).toEqual({
		game: "fine",
		silent: "gone",
		"slow-once": "fine",
		gone: "gone",
		checked: "unsure",
		busy: "unsure",
		page: "gone",
	});
	expect(tries.filter((url) => url.endsWith("/game"))).toHaveLength(1);
});
