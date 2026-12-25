/**
 * Unapplied settings: edits are kept as a draft next to what is saved, and
 * only written when the user applies them. Kept free of imports so it can be
 * tested alone.
 */

type Values = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	Object.getPrototypeOf(value) === Object.prototype;

/** Equal by content: lists item by item, plain objects key by key. */
const sameContent = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (Array.isArray(a) && Array.isArray(b))
		return (
			a.length === b.length && a.every((item, i) => sameContent(item, b[i]))
		);
	if (isPlainObject(a) && isPlainObject(b)) {
		const keys = Object.keys(a).filter((key) => a[key] !== undefined);
		const other = Object.keys(b).filter((key) => b[key] !== undefined);
		return (
			keys.length === other.length &&
			keys.every((key) => sameContent(a[key], b[key]))
		);
	}
	return false;
};

/**
 * Whether two values save the same. An empty string and an unset value are
 * the same: an emptied field saves as unset. Lists and plain objects compare
 * by content, so a list edited back to what is saved is not pending.
 */
const sameValue = (a: unknown, b: unknown): boolean => {
	const blank = (value: unknown) => value === undefined || value === "";
	if (blank(a) && blank(b)) return true;
	return sameContent(a, b);
};

/** The draft's values that differ from what is saved. */
const draftChanges = <T extends Values>(
	saved: T,
	draft: Partial<T>,
): Partial<T> => {
	const changes: Partial<T> = {};
	for (const key of Object.keys(draft) as (keyof T)[]) {
		if (!sameValue(draft[key], saved[key])) changes[key] = draft[key];
	}
	return changes;
};

/**
 * The draft with one value set. A value that matches what is saved leaves
 * the draft, so a field edited back to its saved value is not pending.
 */
const withValue = <T extends Values, K extends keyof T>(
	draft: Partial<T>,
	saved: T,
	key: K,
	value: T[K],
): Partial<T> => {
	const next = { ...draft };
	if (sameValue(value, saved[key])) delete next[key];
	else next[key] = value;
	return next;
};

/**
 * The draft after `applied` was saved: each key that still holds the value
 * that was saved leaves it. A key edited again while saving stays, and so
 * does one that was not saved (because it failed).
 */
const withoutApplied = <T extends Values>(
	draft: Partial<T>,
	applied: Partial<T>,
): Partial<T> => {
	const next = { ...draft };
	for (const key of Object.keys(applied) as (keyof T)[]) {
		if (key in next && sameContent(next[key], applied[key])) delete next[key];
	}
	return next;
};

export type { Values };
export { draftChanges, sameValue, withoutApplied, withValue };
