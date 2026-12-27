import { expect, it } from "vitest";
import { noticeSchema } from "./notice.ts";

it("takes a notice until a day or a moment with its time zone", () => {
	const until = (value: string) =>
		noticeSchema.safeParse({ text: "x", until: value }).success;
	expect(until("2026-12-27")).toBe(true);
	expect(until("2026-12-27T20:00:00Z")).toBe(true);
	expect(until("2026-12-27T20:00:00+01:00")).toBe(true);
	expect(until("2026-12-27T20:00:00")).toBe(false);
	expect(noticeSchema.safeParse({ text: " " }).success).toBe(false);
});
