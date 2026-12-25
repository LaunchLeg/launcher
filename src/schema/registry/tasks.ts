import { z } from "zod";
import { osListSchema } from "./common.ts";
import { type DownloadConfig, downloadConfigSchema } from "./downloads.ts";
import { isKnownKind, type KnownTask, knownTaskSchema } from "./patches.ts";

// What an instance, a mod or a mod version does: files to download, patches
// and choices between them, in order. See ../registry.ts and lib/tasks.

const DOWNLOAD_SOURCES = new Set<string>(
	downloadConfigSchema.options.map((option) => option.shape.source.value),
);

/** Whether a task is a download from a source this launcher knows. */
const isDownloadTask = (task: {
	type: string;
	source?: unknown;
}): task is DownloadConfig =>
	task.type === "download" &&
	typeof task.source === "string" &&
	DOWNLOAD_SOURCES.has(task.source);

// A task this launcher doesn't know: a type, source or kind added in a later
// version. It keeps the instance or mod from being installed, asking for an
// update, rather than failing the whole registry. A known one written wrong
// still fails it.
const unknownTaskSchema = z
	.looseObject({
		type: z.string(),
		source: z.string().optional(),
		kind: z.string().optional(),
	})
	.refine(
		(task) =>
			task.type !== "choice" && !isDownloadTask(task) && !isKnownKind(task),
	)
	.meta({ internal: true });
type UnknownTask = z.infer<typeof unknownTaskSchema>;

const optionTaskSchema = z
	.union([downloadConfigSchema, knownTaskSchema, unknownTaskSchema])
	.meta({
		id: "OptionTask",
		title: "Option task",
		description: "A download or a patch task: what an option of a choice does",
	});
type OptionTask = DownloadConfig | KnownTask | UnknownTask;

const choiceOptionSchema = z
	.object({
		id: z
			.string()
			.regex(/^[\w.-]+$/)
			.meta({
				description:
					"Unique within the choice; the user's pick is kept by it, so keep it once released",
				examples: ["steam"],
			}),
		name: z
			.string()
			.min(1)
			.meta({
				description: "Shown where the user picks it",
				examples: ["Steam"],
			}),
		description: z
			.string()
			.optional()
			.meta({
				description: "Shown under the choice, while it is picked",
				examples: ["Needs a Steam account that owns the game"],
			}),
		default: z.boolean().optional().meta({
			description:
				"Picked until the user picks another. The first one offered when none is.",
		}),
		os: osListSchema.optional().meta({
			description:
				"The variants it is offered for. Every one when not set; also, it is offered only where one of its tasks is.",
		}),
		tasks: z.array(optionTaskSchema).meta({
			description: "What it does in place of the choice, in order",
		}),
	})
	.meta({
		id: "ChoiceOption",
		title: "Choice option",
		description: "One of the options of a choice",
	});

const choiceTaskSchema = z
	.object({
		type: z.literal("choice"),
		id: z
			.string()
			.regex(/^[\w.-]+$/)
			.meta({
				description:
					"Unique within the instance, or within the mod and its versions, whose choices with one id are one: the user picks once for both. Keep it once released.",
				examples: ["source"],
			}),
		name: z
			.string()
			.min(1)
			.meta({ examples: ["Download source"] }),
		description: z.string().optional(),
		os: osListSchema.optional().meta({
			description: "The variants it is for. Every one when not set.",
		}),
		options: z.array(choiceOptionSchema).min(1),
	})
	.meta({
		id: "Choice",
		title: "Choice",
		description:
			"Options the user picks one of, such as where to download the files from: the picked option's tasks run in its place. Picked when installing, and changed in the instance's settings or the mod's details.",
	});
type ChoiceTask = z.infer<typeof choiceTaskSchema>;

const taskSchema = z
	.union([
		downloadConfigSchema,
		choiceTaskSchema,
		knownTaskSchema,
		unknownTaskSchema,
	])
	.meta({
		id: "Task",
		title: "Task",
		description:
			'One step: files to download ("type": "download"), a patch task ("type": "patch") or a choice between steps ("type": "choice")',
	});
type Task = OptionTask | ChoiceTask;

const tasksSchema = z.array(taskSchema);

export type { ChoiceTask, OptionTask, Task, UnknownTask };
export { isDownloadTask, tasksSchema };
