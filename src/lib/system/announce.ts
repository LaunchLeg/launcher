/*
 * Short messages for screen readers, about what happens away from where the
 * focus is. components/shell/accessibility.tsx has the region they are read
 * from.
 */

interface Announcement {
	id: number;
	text: string;
}

// Long enough to be read, then gone: the region is not a log
const KEEP_MS = 10_000;

let announcements: readonly Announcement[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

const update = (next: readonly Announcement[]) => {
	announcements = next;
	for (const listener of listeners) listener();
};

/** Has a screen reader say something once it is done with what it says now. */
const announce = (text: string) => {
	const id = ++lastId;
	update([...announcements, { id, text }]);
	setTimeout(
		() => update(announcements.filter((message) => message.id !== id)),
		KEEP_MS,
	);
};

const subscribeAnnouncements = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

const getAnnouncements = () => announcements;

export { announce, getAnnouncements, subscribeAnnouncements };
