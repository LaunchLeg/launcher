// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

const tool = (id: string, name: string, settings: object) => ({
	id,
	name,
	assets: { logo: "/logo.svg" },
	launch: { executable: "tool.exe" },
	run: { args: ["{file}"] },
	tasks: [
		{
			type: "download",
			source: "https",
			url: `https://files.example.com/${id}`,
			path: "tool.exe",
		},
	],
	...settings,
});

test("each tool says what it is for, installed or not", async () => {
	const { screen } = await renderApp("/tools", {
		registry: {
			...games,
			tools: [
				tool("eden", "Eden", {
					description: "Plays **Switch** games.\n\nNeeds its own keys.",
					platforms: ["switch"],
				}),
				tool("other", "Other", { description: "Plays older games." }),
				tool("bare", "Bare", { platforms: ["switch"] }),
			],
		},
		files: {
			"C:\\Config\\library\\eden\\app.json": {
				appId: "eden",
				instanceId: "app",
				appName: "Eden",
				os: "windows",
				installPath: "C:\\Store\\eden",
				status: "installed",
			},
			"C:\\Store\\eden\\tool.exe": "tool",
		},
	});
	const row = async (name: string) =>
		(await screen.findByText(name, { selector: "li span" })).closest("li")
			?.textContent;
	const eden = await row("Eden");
	// Only the first paragraph, as plain text
	expect(eden).toContain("Plays Switch games.");
	expect(eden).not.toContain("keys");
	expect(eden).toContain("No games installed for it · Nintendo Switch");
	expect(await row("Other")).toBe("OtherPlays older games.");
	expect(await row("Bare")).toBe("BareNintendo Switch");
});
