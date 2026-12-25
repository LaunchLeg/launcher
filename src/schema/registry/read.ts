import type { z } from "zod";
import {
	appSchema,
	type RegistryDetails,
	registrySchema,
	type SkippedEntry,
	toolSchema,
} from "./app.ts";

/*
 * Reading a registry for a player: a mistake in one game leaves out that game,
 * not every other one too. The author's tools (./report/) check the whole.
 */

const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** The first thing that doesn't fit the format, and where it is. */
const formatIssue = (error: z.ZodError): string => {
	const issue = error.issues[0];
	return issue ? `${issue.path.join(".") || "(root)"}: ${issue.message}` : "";
};

/** The entries of a list that fit, and those that don't. */
const sift = (list: unknown, schema: z.ZodType, tool: boolean) => {
	const skipped: SkippedEntry[] = [];
	if (!Array.isArray(list)) return { list, skipped };
	const text = (value: unknown) =>
		typeof value === "string" ? value : undefined;
	const fitting = list.filter((entry, index) => {
		const { error } = schema.safeParse(entry);
		if (!error) return true;
		const { id, name } = isObject(entry) ? entry : {};
		skipped.push({
			...(tool && { tool }),
			index,
			id: text(id),
			name: text(name),
			detail: formatIssue(error),
		});
		return false;
	});
	return { list: fitting, skipped };
};

type ReadRegistry =
	| { registry: RegistryDetails; error?: undefined }
	| { registry?: undefined; error: string };

/**
 * Reads a registry's JSON. The games and tools that don't fit the format are
 * left out and named in `skipped`. A mistake outside them, or in every one,
 * refuses the registry, with what is wrong.
 */
const readRegistry = (body: unknown): ReadRegistry => {
	const whole = registrySchema.safeParse(body);
	if (whole.success) return { registry: whole.data };
	const refused = { error: formatIssue(whole.error) };
	if (!isObject(body)) return refused;
	const apps = sift(body.apps, appSchema, false);
	const tools = sift(body.tools, toolSchema, true);
	const rest = registrySchema.safeParse({
		...body,
		apps: apps.list,
		tools: tools.list,
	});
	if (!rest.success) return refused;
	const registry = rest.data;
	if (!registry.apps.length && !registry.tools?.length) return refused;
	registry.skipped = [
		...(registry.skipped ?? []),
		...apps.skipped,
		...tools.skipped,
	];
	return { registry };
};

/**
 * The registry with the games and tools that were left out as `previous`, its
 * copy read before, has them: a mistake in a new version doesn't take a game
 * away from those who have it.
 */
const withKeptEntries = (
	registry: RegistryDetails,
	previous: RegistryDetails | null | undefined,
): RegistryDetails => {
	if (!registry.skipped?.length || !previous) return registry;
	const apps = [...registry.apps];
	const tools = [...(registry.tools ?? [])];
	const known = new Set([...apps, ...tools].map(({ id }) => id));
	const skipped = registry.skipped.map((entry) => {
		const { id, index, tool } = entry;
		if (!id || entry.kept || known.has(id)) return entry;
		const put = <T extends { id: string }>(list: T[], old: T[] | undefined) => {
			const found = old?.find((other) => other.id === id);
			if (!found) return entry;
			known.add(id);
			list.splice(index, 0, found);
			return { ...entry, kept: true };
		};
		return tool ? put(tools, previous.tools) : put(apps, previous.apps);
	});
	return {
		...registry,
		apps,
		...((registry.tools || tools.length > 0) && { tools }),
		skipped,
	};
};

export { readRegistry, withKeptEntries };
