import type { ModLayout } from "#schema/library.js";

/*
 * Where the files of a package go in the game's folder. Packages of a site
 * like Thunderstore aren't laid out as the folder is: rules of the game say
 * which of its folders each file belongs in, as other mod managers read them.
 */

interface PlacedFile {
	from: string;
	to: string;
	// The player's once it is there, so it is never replaced or removed
	once?: boolean;
}

// What a site shows of a package, of no use in the game's folder
const ABOUT =
	/^(manifest\.json|icon\.png|(readme|changelog|licen[cs]e)(\..*)?)$/i;

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

type Rule = ModLayout["rules"][number];

/** The rule whose folder a file is in, and its path from that folder. */
const folderRule = (file: string, rules: Rule[]) => {
	const names = file.split("/");
	for (const [index, name] of names.slice(0, -1).entries()) {
		const rule = rules.find(
			({ route }) => baseName(route).toLowerCase() === name.toLowerCase(),
		);
		if (rule) return { rule, rest: names.slice(index + 1).join("/") };
	}
	return undefined;
};

/** The rule for a file by its extension, the longest that fits. */
const extensionRule = (file: string, rules: Rule[]) => {
	const name = file.toLowerCase();
	const fits = rules.flatMap((rule) =>
		rule.extensions
			.filter((extension) => name.endsWith(extension.toLowerCase()))
			.map((extension) => ({ rule, length: extension.length })),
	);
	return fits.sort((a, b) => b.length - a.length)[0]?.rule;
};

const isPlayers = (path: string, rules: Rule[]) =>
	rules.some(
		({ place, route }) =>
			place === "player" &&
			path.toLowerCase().startsWith(`${route.toLowerCase()}/`),
	);

/** Where each of a package's `files` goes; one left out isn't put anywhere. */
const placeFiles = (
	files: string[],
	{ name, root, folder, rules }: ModLayout,
): PlacedFile[] => {
	if (root !== undefined) {
		const prefix = root ? `${root.toLowerCase()}/` : "";
		return files
			.filter(
				(file) => file.toLowerCase().startsWith(prefix) && !ABOUT.test(file),
			)
			.map((from) => {
				const to = from.slice(prefix.length);
				return { from, to, ...(isPlayers(to, rules) && { once: true }) };
			});
	}
	if (folder !== undefined)
		return files.map((from) => ({ from, to: `${folder}/${name}/${from}` }));

	const fallback = rules.find((rule) => rule.default) ?? rules[0];
	if (!fallback) return [];
	return files.flatMap((from): PlacedFile[] => {
		const inFolder = folderRule(from, rules);
		const rule = inFolder?.rule ?? extensionRule(from, rules) ?? fallback;
		const own = rule.place === "own" || rule.place === "own-tree";
		// Some mods read their own icon and manifest, but only a folder of the
		// package's own has room for them
		if (ABOUT.test(from) && !own) return [];
		const rest =
			inFolder?.rest ?? (rule.place === "own-tree" ? from : baseName(from));
		return [
			{
				from,
				to: [rule.route, ...(own ? [name] : []), rest].join("/"),
				...(rule.place === "player" && { once: true }),
			},
		];
	});
};

export type { PlacedFile };
export { placeFiles };
