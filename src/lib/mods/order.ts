/*
 * The order an instance's mods are put in the game folder in: when several
 * bring the same file, the last one wins. The registry's order (the user's
 * own mods after it) unless the user picked another.
 */

/** A file several mods have, or whose mod's version is not the one on disk. */
interface SharedFile {
	path: string;
	mods: string[];
	// The mod whose version is on disk, when it is one's
	holder: string | null;
}

/**
 * The items in the order picked. The ones `order` doesn't name, such as a
 * mod the registry gained since, keep their places; the others share out
 * theirs.
 */
const byOrder = <T extends { id: string }>(
	items: readonly T[],
	order: readonly string[] | undefined,
): T[] => {
	if (!order?.length) return [...items];
	const place = new Map(order.map((id, index) => [id, index]));
	const at = (item: T) => place.get(item.id) ?? 0;
	const listed = items
		.filter((item) => place.has(item.id))
		.sort((a, b) => at(a) - at(b));
	return items.map((item) =>
		place.has(item.id) ? (listed.shift() as T) : item,
	);
};

/** Which of the mods in `order` has a file in the end. */
const winnerOf = (
	file: SharedFile,
	order: readonly string[],
): string | undefined =>
	[...order].reverse().find((id) => file.mods.includes(id));

/**
 * The mods to put in the folder again, in order, so that every file is the
 * one of the last mod in `order` (the mods that are on) that has it. Putting
 * one in writes all of its files, so the ones that win over it come again
 * after it.
 */
const reinstallPlan = (
	files: readonly SharedFile[],
	order: readonly string[],
): string[] => {
	const again = new Set<string>();
	for (const file of files) {
		const winner = winnerOf(file, order);
		if (winner !== undefined && file.holder !== winner) again.add(winner);
	}
	for (const id of order) {
		if (!again.has(id)) continue;
		for (const file of files) {
			if (!file.mods.includes(id)) continue;
			const winner = winnerOf(file, order);
			if (winner !== undefined) again.add(winner);
		}
	}
	return order.filter((id) => again.has(id));
};

/** What a mod shares with the others that are on. */
interface Overlap {
	// The other mods, in order
	others: string[];
	files: number;
	// How many of the files are this mod's in the end
	won: number;
}

/** What `id` shares with the mods in `order`; undefined for nothing. */
const overlapOf = (
	files: readonly SharedFile[],
	order: readonly string[],
	id: string,
): Overlap | undefined => {
	if (!order.includes(id)) return undefined;
	const others = new Set<string>();
	let count = 0;
	let won = 0;
	for (const file of files) {
		if (!file.mods.includes(id)) continue;
		const rest = file.mods.filter((m) => m !== id && order.includes(m));
		if (!rest.length) continue;
		for (const other of rest) others.add(other);
		count++;
		if (winnerOf(file, order) === id) won++;
	}
	return count
		? { others: order.filter((m) => others.has(m)), files: count, won }
		: undefined;
};

export type { Overlap, SharedFile };
export { byOrder, overlapOf, reinstallPlan, winnerOf };
