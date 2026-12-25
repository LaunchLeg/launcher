import { beforeEach, describe, expect, it, vi } from "vitest";

// What each watch_games call gave: its games, and how to answer it
const calls: { targets: unknown; answer: (keys: string[]) => void }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
	Channel: class {
		onmessage: (keys: string[]) => void = () => {};
	},
	invoke: vi.fn(
		async (
			_cmd: string,
			args: {
				targets: unknown;
				channel: { onmessage: (keys: string[]) => void };
			},
		) => {
			calls.push({
				targets: args.targets,
				answer: (keys) => args.channel.onmessage(keys),
			});
		},
	),
}));

const { createGameWatch } = await import("#lib/launch/running.js");

const game = (key: string) => ({ key, dir: `/games/${key}`, executable: "g" });

describe("createGameWatch", () => {
	beforeEach(() => {
		calls.length = 0;
	});

	it("hands on every look, also one that saw the same", async () => {
		const seen = vi.fn();
		await createGameWatch(seen).watch([game("a")]);
		expect(calls[0].targets).toEqual([game("a")]);
		calls[0].answer(["a"]);
		calls[0].answer(["a"]);
		calls[0].answer([]);
		expect(seen.mock.calls).toEqual([[["a"]], [["a"]], [[]]]);
	});

	it("drops answers for a list given before", async () => {
		const seen = vi.fn();
		const { watch, stop } = createGameWatch(seen);
		await watch([]);
		await watch([game("a")]);
		// The first list was empty while the library loaded
		calls[0].answer([]);
		expect(seen).not.toHaveBeenCalled();
		calls[1].answer(["a"]);
		expect(seen).toHaveBeenCalledWith(["a"]);
		stop();
		calls[1].answer([]);
		expect(seen).toHaveBeenCalledTimes(1);
	});
});
