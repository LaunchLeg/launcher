import { describe, expect, it } from "vitest";
import { COMMANDS } from "#lib/core/commands.js";

const sources = import.meta.glob<string>("../../../src-tauri/src/lib.rs", {
	query: "?raw",
	import: "default",
	eager: true,
});
const libRs = Object.values(sources)[0];

describe("COMMANDS", () => {
	it("lists the commands lib.rs registers, in its order", () => {
		const handler = libRs.match(/generate_handler!\[([\s\S]*?)\]\)/)?.[1];
		expect(handler).toBeDefined();
		const registered = (handler ?? "")
			.split("\n")
			.map((line) => line.replace(/\/\/.*/, "").trim())
			.filter(Boolean)
			.map((path) => path.replace(/,$/, "").split("::").pop());
		expect([...COMMANDS]).toEqual(registered);
	});
});
