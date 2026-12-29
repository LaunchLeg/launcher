import { getVersion } from "@tauri-apps/api/app";
import { useSyncExternalStore } from "react";
import { getSeenVersion, setSeenVersion } from "#lib/settings/preferences.js";
import { isNightly } from "#lib/system/nightly.js";
import changelog from "../../../CHANGELOG.md?raw";

/*
 * What changed in the launcher, from CHANGELOG.md, which is built into it. A
 * version whose changes weren't looked at yet is pointed out until they are.
 */

interface Release {
	version: string;
	// Markdown
	text: string;
}

/**
 * The versions a changelog lists, in its order. What isn't out yet is in the
 * nightly build `running`, and left out for any other version.
 */
const readReleases = (markdown: string, running = ""): Release[] =>
	markdown
		.replace(/\r\n/g, "\n")
		.split(/^## /m)
		.slice(1)
		.flatMap((section) => {
			const [heading, ...lines] = section.split("\n");
			const version =
				heading.trim() === "Unreleased" && isNightly(running)
					? running
					: heading.trim();
			// The further lines of a paragraph or a list item belong to it
			const text = lines
				.join("\n")
				.replace(/(?<!\n)\n *(?=[^\s*#-])/g, " ")
				.trim();
			return /^\d/.test(version) && text ? [{ version, text }] : [];
		});

const releases = readReleases(changelog);

/** What the launcher that runs has, a nightly build's own changes first. */
const listReleases = async () => readReleases(changelog, await getVersion());

let unseen = false;
const listeners = new Set<() => void>();
const setUnseen = (next: boolean) => {
	unseen = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Whether the launcher was updated, and its changes weren't looked at yet. */
const useUnseenChanges = () => useSyncExternalStore(subscribe, () => unseen);

/**
 * At startup: whether this version is new here. The first one ever isn't, and
 * nightly builds aren't pointed out: there is one every day.
 */
const checkWhatsNew = async (known = releases) => {
	const version = await getVersion();
	const seen = await getSeenVersion();
	if (seen === version) return;
	if (seen !== undefined && known.some((r) => r.version === version))
		setUnseen(true);
	else await setSeenVersion(version);
};

const markWhatsNewSeen = async () => {
	setUnseen(false);
	await setSeenVersion(await getVersion());
};

export type { Release };
export {
	checkWhatsNew,
	listReleases,
	markWhatsNewSeen,
	readReleases,
	releases,
	useUnseenChanges,
};
