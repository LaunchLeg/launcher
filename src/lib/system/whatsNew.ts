import { getVersion } from "@tauri-apps/api/app";
import { useSyncExternalStore } from "react";
import { getSeenVersion, setSeenVersion } from "#lib/settings/preferences.js";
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

/** The versions a changelog lists, in its order; what isn't out yet is left out. */
const readReleases = (markdown: string): Release[] =>
	markdown
		.replace(/\r\n/g, "\n")
		.split(/^## /m)
		.slice(1)
		.flatMap((section) => {
			const [heading, ...lines] = section.split("\n");
			const version = heading.trim();
			// A list item's further lines belong to it
			const text = lines
				.join("\n")
				.replace(/\n {2,}(?=[^\s*-])/g, " ")
				.trim();
			return /^\d/.test(version) && text ? [{ version, text }] : [];
		});

const releases = readReleases(changelog);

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

/** At startup: whether this version is new here. The first one ever isn't. */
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
	markWhatsNewSeen,
	readReleases,
	releases,
	useUnseenChanges,
};
