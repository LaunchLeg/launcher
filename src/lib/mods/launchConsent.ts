import BRAND from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import { tracksAddress } from "#lib/download/request.js";
import { enabledMods } from "#lib/mods/core.js";
import { modParts } from "#lib/mods/parts.js";
import type { AgreedMod, LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	type DownloadConfig,
	type InstanceDetails,
	isDownloadTask,
	type ModDetails,
	type Os,
} from "#schema/registry.js";

/*
 * Launch mods bring their files before every launch, so whoever writes the
 * registry could run new code on a game the player never updates. The player
 * agrees to each one first: installing the game agrees to those it has then,
 * turning one on agrees to it, and one the registry adds later is asked
 * about. Where the player updates by hand, so is one whose tasks or files
 * changed since. What was agreed to is kept in the library entry
 * (`agreedMods`). A brand that takes no other registries asks nothing: its
 * mods come from whoever made the launcher.
 */

/** A launch mod the player is asked about. */
interface AskedMod {
	id: string;
	name: string;
	reason: "new" | "changed";
	// The sites its files come from
	hosts: string[];
}

/** "without": start as it is; undefined when the question was closed. */
type ModsAnswer = "allow" | "without" | undefined;

type Entry = LibraryEntry | undefined;

const digest = async (value: unknown): Promise<string> => {
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(value)),
	);
	return [...new Uint8Array(hash)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
};

// What a download says of its file, without the checksums the player's kept
// files are left out of, and an address that is another one each time
const described = (dl: DownloadConfig): object => ({
	...dl,
	keptChecksum: undefined,
	...(dl.source === "request" &&
		!tracksAddress(dl) && {
			resolved: undefined,
			resolvedDigest: undefined,
			resolvedSize: undefined,
		}),
});

// What the mod does, and the version and options the player picked for it:
// with another pick, other tasks are the player's own doing
const markOf = async (
	mod: ModDetails,
	entry: Entry,
	os: Os,
): Promise<AgreedMod> => {
	const [picks, tasks] = await Promise.all([
		digest([entry?.modVersions?.[mod.id], entry?.modChoices?.[mod.id]]),
		digest(
			modParts(mod, entry, os).resolved.map((task) =>
				isDownloadTask(task) ? described(task) : task,
			),
		),
	]);
	return { picks, tasks };
};

/** What installing a game agrees to: the launch mods it starts with. */
const agreedAtInstall = async (
	app: AppDetails,
	instance: InstanceDetails,
	entry: Entry,
	os: Os,
): Promise<Record<string, AgreedMod>> =>
	Object.fromEntries(
		await Promise.all(
			enabledMods(app, instance, entry, os, "launch").map(async (mod) => [
				mod.id,
				await markOf(mod, entry, os),
			]),
		),
	);

// The addresses that can give another file any time: nothing in the registry
// says which it is
const looseAddresses = (downloads: DownloadConfig[]): string[] =>
	downloads.flatMap((dl) => {
		if (dl.resolvedChecksum !== undefined) return [];
		if (dl.source === "https") return [dl.url, ...(dl.parts ?? [])];
		return dl.source === "torrent" && !dl.url.startsWith("magnet:")
			? [dl.url]
			: [];
	});

// Which files the loose addresses give now, or "" when a server doesn't say
const filesNow = async (addresses: string[]): Promise<string> => {
	const versions = await invokeCommand<(string | null)[]>("file_versions", {
		urls: addresses,
	}).catch((err) => {
		console.warn("Asking which files a mod gets failed:", err);
		return [null];
	});
	return versions.includes(null) ? "" : digest(versions);
};

const hostsOf = (downloads: DownloadConfig[]): string[] => [
	...new Set(
		downloads.flatMap((dl) => {
			const found =
				(dl.source === "release" || dl.source === "actions") && dl.resolved
					? dl.resolved.url
					: "url" in dl
						? dl.url
						: undefined;
			const host = found && URL.canParse(found) && new URL(found).host;
			return host ? [host] : [];
		}),
	),
];

interface ConsentOptions {
	app: AppDetails;
	instance: InstanceDetails;
	entry: Entry;
	os: Os;
	// The player updates by hand, so changes are asked about too
	byHand: boolean;
	// Nothing is fetched: changed mods stay as they are
	offline: boolean;
	ask: (mods: AskedMod[]) => Promise<ModsAnswer>;
}

interface Consent {
	// Launch mods that stay as they are: none of their steps run
	held: Set<string>;
	// For the entry
	agreedMods: Record<string, AgreedMod>;
	// New ones to turn off, by id
	off: Record<string, false>;
}

/**
 * Which launch mods may bring and run what they have now, once the player
 * agreed to what is new. Undefined when the question was closed: nothing
 * launches.
 */
const agreeToLaunchMods = async ({
	app,
	instance,
	entry,
	os,
	byHand: updatesByHand,
	offline,
	ask,
}: ConsentOptions): Promise<Consent | undefined> => {
	const byHand = updatesByHand && BRAND.customRegistries;
	const kept = entry?.agreedMods;
	// Agreed to before that was kept: turned on by the player, or it ran with
	// the game already. Later on, a mod that ran may be one a registry added
	// while the game was open.
	const isKnown = (mod: ModDetails) =>
		!!kept?.[mod.id] ||
		entry?.mods?.[mod.id] === true ||
		(!kept && !!entry?.workedMods?.[mod.id]);
	const agreed: Record<string, AgreedMod> = {};

	// A mod that installs along with the game may become a launch mod: what it
	// was when the player turned it on tells whether it is still that one
	for (const mod of enabledMods(app, instance, entry, os, "install")) {
		if (!isKnown(mod)) continue;
		const mark = await markOf(mod, entry, os);
		const before = kept?.[mod.id];
		agreed[mod.id] = before?.picks === mark.picks ? before : mark;
	}

	const looked = await Promise.all(
		enabledMods(app, instance, entry, os, "launch").map(async (mod) => {
			const { downloads } = modParts(mod, entry, os);
			const mark = await markOf(mod, entry, os);
			const addresses = looseAddresses(downloads);
			if (byHand && !offline && addresses.length)
				mark.files = await filesNow(addresses);
			const before = kept?.[mod.id];
			const samePicks = before?.picks === mark.picks;
			const tasksChanged = samePicks && before.tasks !== mark.tasks;
			const filesChanged =
				samePicks &&
				before.files !== undefined &&
				mark.files !== undefined &&
				// A server that doesn't say may give another one
				(before.files !== mark.files || !mark.files);
			const reason: AskedMod["reason"] | undefined = !isKnown(mod)
				? "new"
				: (byHand || offline) && (tasksChanged || filesChanged)
					? "changed"
					: undefined;
			// Not asked about now: the next time compares with the same files
			if (offline && samePicks && !tasksChanged) mark.files = before.files;
			return { mod, mark, before, reason, hosts: hostsOf(downloads) };
		}),
	);

	const asked = looked.flatMap(({ mod, reason, hosts }) =>
		reason === "new" || (reason && !offline)
			? [{ id: mod.id, name: mod.name, reason, hosts }]
			: [],
	);
	const answer =
		asked.length && BRAND.customRegistries ? await ask(asked) : "allow";
	if (!answer) return undefined;

	const held = new Set<string>();
	const off: Record<string, false> = {};
	for (const { mod, mark, before, reason } of looked) {
		if (reason === "new" && answer === "without") {
			held.add(mod.id);
			off[mod.id] = false;
		} else if (reason === "changed" && (offline || answer === "without")) {
			held.add(mod.id);
			// Asked about again next time
			if (before) agreed[mod.id] = before;
		} else agreed[mod.id] = mark;
	}
	return { held, agreedMods: agreed, off };
};

export type { AskedMod, ModsAnswer };
export { agreedAtInstall, agreeToLaunchMods };
