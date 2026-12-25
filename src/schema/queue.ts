import { z } from "zod";

/*
 * The download queue as it is kept across restarts (downloads.json in the
 * config folder). Only what a job was for: its steps are put together again
 * from the registry as it is then, never from here. No addresses a page
 * handed over, no cookies, accounts or passwords.
 */

const jobRecordSchema = z.object({
	// What brought it: a first install or a repair, an update, one mod, or the
	// files of a mod the user added from an address
	kind: z.enum(["install", "update", "mod", "localMod"]),
	appId: z.string(),
	instanceId: z.string(),
	// The mod, for `mod` and `localMod`
	modId: z.string().optional(),
	// Where the install puts shortcuts once it is done
	shortcuts: z.array(z.enum(["desktop", "menu", "steam"])).optional(),
	// How a local mod's archive unpacks
	extract: z.object({ stripRoot: z.boolean().optional() }).optional(),
});
type JobRecord = z.infer<typeof jobRecordSchema>;

const savedJobSchema = jobRecordSchema.extend({
	installDir: z.string(),
	// The steps that finished, in order (see stepKey): left out next time,
	// as long as the job still starts with them
	done: z.array(z.string()),
	// For a torrent halfway: the player's files that were there before it (see
	// lib/instance/keep). Any other it finds may be one it had not finished.
	kept: z.array(z.string()).optional(),
	// The user paused it
	paused: z.boolean(),
	// What it failed with, when it waited for a retry
	error: z
		.object({
			key: z.string().startsWith("errors."),
			params: z.record(z.string(), z.string()).optional(),
		})
		.optional(),
});
type SavedJob = z.infer<typeof savedJobSchema>;

const savedQueueSchema = z.object({
	version: z.literal(1),
	// In the order they run
	jobs: z.array(savedJobSchema),
});
type SavedQueue = z.infer<typeof savedQueueSchema>;

export type { JobRecord, SavedJob, SavedQueue };
export { savedQueueSchema };
