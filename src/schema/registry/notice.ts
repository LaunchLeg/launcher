import { z } from "zod";

// What an author tells players in the launcher itself. See ../registry.ts.

const NOTICE_KINDS = ["info", "warning"] as const;

const noticeSchema = z
	.object({
		text: z
			.string()
			.trim()
			.min(1)
			.meta({
				description:
					"What it says. Paragraphs, lists, bold and https:// links, as in news.",
				examples: ["This version gets no more fixes. Please move to **2.0**."],
			}),
		kind: z.enum(NOTICE_KINDS).optional().catch(undefined).meta({
			description: "How much it matters. info when not set.",
		}),
		url: z
			.url({ protocol: /^https$/ })
			.optional()
			.meta({
				description: "Where to read more, opened in the browser",
				pattern: "^https://",
			}),
		until: z
			.union([z.iso.datetime({ offset: true }), z.iso.date()])
			.optional()
			.meta({
				description:
					"When it stops being shown: a moment with its time zone, or a day as YYYY-MM-DD, to the end of it. Until it is taken out when not set.",
				examples: ["2026-12-27T20:00:00Z", "2026-12-31"],
			}),
	})
	.meta({
		id: "Notice",
		title: "Notice",
		description: "A message shown to players until it is no longer needed",
	});
type Notice = z.infer<typeof noticeSchema>;

export type { Notice };
export { noticeSchema };
