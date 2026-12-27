import { expect, test } from "vitest";
import { currentNotices, noticeKey } from "#lib/library/notices.js";

test("shows notices until their time, a day to its end", () => {
	const at = new Date("2026-12-27T15:00:00").getTime();
	const shown = currentNotices(
		[
			undefined,
			{ text: "always" },
			{ text: "today", until: "2026-12-27" },
			{ text: "yesterday", until: "2026-12-26" },
			{ text: "later", until: new Date(at + 1000).toISOString() },
			{ text: "over", until: new Date(at - 1000).toISOString() },
		],
		at,
	);
	expect(shown.map(({ text }) => text)).toEqual(["always", "today", "later"]);
});

test("one with another text is another one", () => {
	expect(noticeKey("a", { text: "x" })).toBe(
		noticeKey("a", { text: "x", kind: "warning" }),
	);
	expect(noticeKey("a", { text: "x" })).not.toBe(noticeKey("a", { text: "y" }));
	expect(noticeKey("a", { text: "x" })).not.toBe(noticeKey("b", { text: "x" }));
});
