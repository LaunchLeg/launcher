import { z } from "zod";

/*
 * Mod profiles: a selection of mods under a name, which players can share.
 * One that comes from a file or a pasted code is untrusted: everything in it
 * is checked and limited here, and it is only ever read into the mods
 * screen's draft, where what the instance doesn't offer is left out (see
 * lib/mods/profiles).
 */

const PROFILE_PREFIX = "profile:";

// What a shared file says it is, so another JSON file isn't taken for one
const PROFILE_FORMAT = "mod-profile";
const PROFILE_VERSION = 1;

const ID_LENGTH = 200;
const TEXT_LENGTH = 2000;
const MOST = 2000;

const hasControls = (text: string) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: what it looks for
	/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(
		text,
	);

const id = z
	.string()
	.min(1)
	.max(ID_LENGTH)
	.refine((text) => !hasControls(text));

// Fewer entries than a list of mods could ever need
const recordOf = <T extends z.ZodType>(value: T) =>
	z.record(id, value).refine((entries) => Object.keys(entries).length <= MOST);

// A name shown in the launcher: one plain line
const nameSchema = z
	.string()
	.trim()
	.min(1)
	.max(100)
	.refine((name) => !hasControls(name));

/** An https address without a name and password in it. */
const isPlainAddress = (address: string): boolean => {
	try {
		const url = new URL(address);
		return url.protocol === "https:" && !url.username && !url.password;
	} catch {
		return false;
	}
};

const profileModSchema = z.object({
	on: z.boolean(),
	version: id.optional(),
	// The options picked, by choice id
	choices: recordOf(id).optional(),
	// The values set, by setting id. Whether one fits is up to the registry.
	settings: recordOf(
		z.union([
			z
				.string()
				.max(TEXT_LENGTH)
				.refine((text) => !hasControls(text)),
			z.number(),
			z.boolean(),
		]),
	).optional(),
});

// One of the user's own mods: never its files or where they came from on the
// computer, only an address others can reach too
const profileLocalSchema = z.object({
	name: nameSchema,
	on: z.boolean(),
	url: z.string().max(TEXT_LENGTH).refine(isPlainAddress).optional(),
});

const modProfileDataSchema = z.object({
	mods: recordOf(profileModSchema),
	// The order their files go in, by mod id
	order: z.array(id).max(MOST).optional(),
	custom: z.array(profileLocalSchema).max(MOST).optional(),
});
type ModProfileData = z.infer<typeof modProfileDataSchema>;

const modProfileSchema = z.object({
	// "profile:<uuid>"
	id: z.string().startsWith(PROFILE_PREFIX),
	name: nameSchema,
	data: modProfileDataSchema,
});
type ModProfile = z.infer<typeof modProfileSchema>;

/** A profile as it is shared, in a file or a code. */
const sharedProfileSchema = z.object({
	format: z.literal(PROFILE_FORMAT),
	version: z.literal(PROFILE_VERSION),
	// The game's id: mods are named by the ids they have in it
	app: id,
	name: nameSchema,
	...modProfileDataSchema.shape,
});
type SharedProfile = z.infer<typeof sharedProfileSchema>;

export type { ModProfile, ModProfileData, SharedProfile };
export {
	hasControls,
	isPlainAddress,
	modProfileDataSchema,
	modProfileSchema,
	nameSchema,
	PROFILE_FORMAT,
	PROFILE_PREFIX,
	PROFILE_VERSION,
	sharedProfileSchema,
};
