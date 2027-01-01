import { z } from "zod";
import { mergeData } from "#lib/cloud/merge.js";
import { toLauncherError } from "#lib/core/errors.js";
import { sameValue } from "#lib/settings/draft.js";
import { type LauncherData, launcherDataSchema } from "#schema/launcherData.js";

/*
 * Keeps the launcher's data (lib/data/transfer) the same as the cloud's. Kept
 * out of it:
 *
 * - startup presets: their arguments and variables run with a game, and a
 *   server someone took over must not be able to bring any,
 * - pictures, which are large,
 * - `played`, an older release's record: each computer moves its own into a
 *   version's (lib/data/migrate), which would count it twice.
 */

const registrySchema = launcherDataSchema.shape.registries.unwrap().element;

/** A registry another computer added, which this one's player hasn't. */
const waitingSchema = registrySchema.extend({
	// Not wanted here: it stays in the cloud, and isn't offered again
	ignored: z.boolean().optional(),
});
type WaitingRegistry = z.infer<typeof waitingSchema>;

const syncStateSchema = z.object({
	// The server and account it is of
	account: z.string(),
	revision: z.number(),
	// The cloud's data as it was last taken in here
	base: launcherDataSchema.optional(),
	// Data being saved: should its answer be lost, this tells it arrived
	sent: launcherDataSchema.optional(),
	waiting: z.array(waitingSchema).default([]),
	at: z.number().optional(),
});
type SyncState = z.infer<typeof syncStateSchema>;

const emptyState = (account: string): SyncState => ({
	account,
	revision: 0,
	waiting: [],
});

/** The data without what isn't synced, read as anything from outside is. */
const syncedData = (data: unknown): LauncherData => {
	const read = launcherDataSchema.parse(data);
	return {
		...read,
		games: Object.fromEntries(
			Object.entries(read.games)
				.map(([id, game]) => {
					const {
						userPresets: _,
						cover: __,
						background: ___,
						played: ____,
						...rest
					} = game;
					return [id, rest] as const;
				})
				.filter(([, game]) =>
					Object.values(game).some((value) => value !== undefined),
				),
		),
	};
};

/**
 * The data with the games' names, for the server's panel: it has no registry
 * to look them up in. One in the cloud stays, as computers whose registries
 * name a game differently would go on changing each other's.
 */
const withNames = (
	data: LauncherData,
	base: LauncherData | undefined,
	nameOf: (appId: string) => string | undefined,
): LauncherData => ({
	...data,
	games: Object.fromEntries(
		Object.entries(data.games).map(([id, game]) => {
			const name = base?.games[id]?.name ?? nameOf(id);
			return [id, name ? { ...game, name } : game] as const;
		}),
	),
});

interface SyncParts {
	/** This computer's data. */
	read: () => Promise<LauncherData>;
	/**
	 * Makes `own`, as it was read, into `merged`; registries only go. Calls
	 * `done` with each game it is through with.
	 */
	apply: (
		own: LauncherData,
		merged: LauncherData,
		done: (appId: string) => void,
	) => Promise<void>;
	save: (state: SyncState) => Promise<void>;
	fetch: () => Promise<{ revision: number; data: unknown }>;
	send: (revision: number, data: LauncherData) => Promise<number>;
}

// How often another computer may get in between before it is left for later
const TRIES = 4;

const withWaiting = (own: LauncherData, waiting: WaitingRegistry[]) => ({
	...own,
	// They aren't removed here, only not added yet
	registries: [
		...own.registries,
		...waiting
			.filter(({ url }) => !own.registries.some((known) => known.url === url))
			.map(({ name, url }) => ({ name, url })),
	],
});

/** One round: takes in what others changed, then saves what changed here. */
const syncData = async (
	{ read, apply, save, fetch, send }: SyncParts,
	start: SyncState,
): Promise<SyncState> => {
	let state = start;
	for (let attempt = 1; ; attempt++) {
		const { revision, data } = await fetch();
		const remote = data === null ? undefined : syncedData(data);
		// A server set up anew, or put back to an earlier day: what it had
		// tells nothing of what it has
		let base = revision >= state.revision ? state.base : undefined;
		if (
			state.sent &&
			revision === state.revision + 1 &&
			sameValue(remote, state.sent)
		)
			base = state.sent;

		const before = await read();
		const own = withWaiting(before, state.waiting);
		const merged = remote ? mergeData(base, own, remote) : own;
		const applied: string[] = [];
		if (!sameValue(own, merged))
			try {
				await apply(before, merged, (appId) => applied.push(appId));
			} catch (err) {
				// The play time of those is in here now: not to be added again
				if (base && remote) {
					const games = { ...base.games };
					for (const appId of applied) {
						const there = remote.games[appId];
						if (there) games[appId] = there;
						else delete games[appId];
					}
					await save({
						...state,
						revision,
						base: { ...base, games },
						sent: undefined,
					});
				}
				throw err;
			}
		const known = new Set(before.registries.map(({ url }) => url));
		const waiting = merged.registries
			.filter(({ url }) => !known.has(url))
			.map(
				(registry) =>
					state.waiting.find(({ url }) => url === registry.url) ?? registry,
			);
		state = {
			account: state.account,
			revision,
			base: remote,
			waiting,
			at: Date.now(),
		};
		if (remote && sameValue(merged, remote)) {
			await save(state);
			return state;
		}

		await save({ ...state, sent: merged });
		try {
			state = {
				...state,
				revision: await send(revision, merged),
				base: merged,
			};
		} catch (err) {
			if (
				toLauncherError(err).key !== "errors.cloud.data_changed" ||
				attempt === TRIES
			)
				throw err;
			await save(state);
			continue;
		}
		await save(state);
		return state;
	}
};

export type { SyncParts, SyncState, WaitingRegistry };
export { emptyState, syncData, syncedData, syncStateSchema, withNames };
