import type { Notice } from "#schema/registry.js";

/* What registries tell players: see the notice of the registry's format. */

/** Whether it is still to be shown. A day counts to its end, by this computer's clock. */
const isCurrent = ({ until }: Notice, now = Date.now()): boolean => {
	if (!until) return true;
	const end = Date.parse(until.includes("T") ? until : `${until}T23:59:59.999`);
	return Number.isNaN(end) || now <= end;
};

const currentNotices = (
	notices: readonly (Notice | undefined)[] | undefined,
	now = Date.now(),
): Notice[] =>
	(notices ?? []).filter(
		(notice): notice is Notice => !!notice && isCurrent(notice, now),
	);

/** What a dismissed one is remembered by: one with another text is new. */
const noticeKey = (registryId: string, { text }: Notice): string =>
	JSON.stringify([registryId, text]);

export { currentNotices, isCurrent, noticeKey };
