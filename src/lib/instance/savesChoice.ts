/*
 * Which files of the folder the player picked are backed up, as the backend
 * reads them (`chosen` in src-tauri/src/files/saves/places.rs). Those checked
 * in the list are paths from that folder and start with a slash
 * ("/slot1.sav", "/profiles"); the rest are patterns the player typed.
 */

const isPick = (entry: string) => entry.startsWith("/");

/** The checked paths inside `folder` ("" for the whole), without itself. */
const picksIn = (files: string[], folder: string) =>
	files.filter((entry) => isPick(entry) && entry.startsWith(`${folder}/`));

/** Whether `folder/name`, or a folder it is in, is checked. */
const isPicked = (files: string[], folder: string, name?: string) => {
	const path = name === undefined ? folder : `${folder}/${name}`;
	return files.some(
		(entry) =>
			isPick(entry) && (entry === path || path.startsWith(`${entry}/`)),
	);
};

/** Checks a path, in place of those inside it, or no longer does. */
const togglePick = (files: string[], path: string) => {
	if (files.includes(path)) return files.filter((entry) => entry !== path);
	const inside = picksIn(files, path);
	return [...files.filter((entry) => !inside.includes(entry)), path];
};

/** The checked paths in `folder` that go through none of the `names` in it. */
const lostPicks = (files: string[], folder: string, names: string[]) => {
	const there = new Set(names);
	return picksIn(files, folder).filter(
		(entry) => !there.has(entry.slice(folder.length + 1).split("/")[0]),
	);
};

const patternsOf = (files: string[]) => files.filter((entry) => !isPick(entry));

/** The choice with the patterns typed, parted by commas, for the old ones. */
const choiceOf = (files: string[], typed: string) => [
	...new Set([
		...files.filter(isPick),
		...typed
			.split(",")
			.map((pattern) => pattern.trim())
			.filter(Boolean),
	]),
];

export { choiceOf, isPicked, lostPicks, patternsOf, picksIn, togglePick };
