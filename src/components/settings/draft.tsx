import { RiCheckLine } from "@remixicon/react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import type { AroundNavHandler } from "wouter";
import Button from "#components/ui/button.js";
import Spinner from "#components/ui/spinner.js";
import { LauncherError } from "#lib/core/errors.js";
import {
	draftChanges,
	type Values,
	withoutApplied,
	withValue,
} from "#lib/settings/draft.js";
import { settingsHome } from "#lib/settings/home.js";
import { announce } from "#lib/system/announce.js";

interface DraftStore {
	drafts: Record<string, Values>;
	update: (scope: string, change: (draft: Values) => Values) => void;
	// Wraps every navigation (see Router): asks before one leaves the settings
	aroundNav: AroundNavHandler;
	asking: boolean;
	leave: () => void;
	stay: () => void;
}

const DraftContext = createContext<DraftStore | undefined>(undefined);

/**
 * Holds the settings screens' unapplied changes, one draft per scope. Around
 * the whole app, so none is lost without the user knowing: leaving settings
 * asks first, and going back in the history, which can't be stopped, keeps
 * them for when the settings open again.
 */
export const SettingsDraftProvider = ({
	children,
}: {
	children: ReactNode;
}) => {
	const [drafts, setDrafts] = useState<Record<string, Values>>({});
	// As they are now, for a navigation in the same event as a change
	const latest = useRef(drafts);
	const store = useCallback((next: Record<string, Values>) => {
		latest.current = next;
		setDrafts(next);
	}, []);
	const update = useCallback<DraftStore["update"]>(
		(scope, change) => {
			const { [scope]: before, ...rest } = latest.current;
			const next = change(before ?? {});
			if (Object.keys(next).length) store({ ...rest, [scope]: next });
			else if (before) store(rest);
		},
		[store],
	);

	// The navigation waiting for the user's answer
	const [leaving, setLeaving] = useState<(() => void) | undefined>(undefined);
	const aroundNav = useCallback<AroundNavHandler>((navigate, to, options) => {
		const home = settingsHome(window.location.pathname);
		if (
			home !== undefined &&
			settingsHome(to) !== home &&
			Object.keys(latest.current).length
		)
			setLeaving(() => () => navigate(to, options));
		else navigate(to, options);
	}, []);
	const stay = useCallback(() => setLeaving(undefined), []);
	const leave = useCallback(() => {
		store({});
		setLeaving(undefined);
		leaving?.();
	}, [leaving, store]);

	const asking = !!leaving;
	const value = useMemo(
		() => ({ drafts, update, aroundNav, asking, leave, stay }),
		[drafts, update, aroundNav, asking, leave, stay],
	);
	return <DraftContext value={value}>{children}</DraftContext>;
};

const useDraftStore = () => {
	const store = useContext(DraftContext);
	if (!store)
		throw new LauncherError(
			"errors.unknown",
			"useDraft must be used within SettingsDraftProvider",
		);
	return store;
};

/**
 * Which draft an instance's settings section uses. Scoped to the instance as
 * well: the settings page stays open when a link switches to another
 * instance, and mod ids repeat between instances of an app.
 */
const draftScope = (appId: string, instanceId: string, section: string) =>
	`${appId}/${instanceId}/${section}`;

/** Which draft a launcher-wide section uses: the same from any instance. */
const launcherDraftScope = (section: string) => `launcher/${section}`;

/** Leaving the settings with unapplied changes: the question and its answers. */
const useLeaveSettings = () => {
	const { aroundNav, asking, leave, stay } = useDraftStore();
	return { aroundNav, asking, leave, stay };
};

/** Whether a scope has changes that are not applied yet. */
const useHasDraft = (scope: string) => scope in useDraftStore().drafts;

/**
 * A screen's settings as the user is editing them. `saved` is what is
 * stored now, with empty strings for unset text; `value` shows the edit
 * where there is one. Nothing is written here: the screen saves `changes`
 * when the user applies them and then calls `applied` with what it saved.
 */
const useDraft = <T extends Values>(scope: string, saved: T) => {
	const { drafts, update } = useDraftStore();
	const draft = (drafts[scope] ?? {}) as Partial<T>;
	const changes = draftChanges(saved, draft);
	return {
		value: <K extends keyof T>(key: K): T[K] =>
			key in changes ? (changes[key] as T[K]) : saved[key],
		set: <K extends keyof T>(key: K, value: T[K]) =>
			update(scope, (current) =>
				withValue(current as Partial<T>, saved, key, value),
			),
		changes,
		count: Object.keys(changes).length,
		isPending: (key: keyof T) => key in changes,
		discard: () => update(scope, () => ({})),
		// Takes out what was saved, keeping anything edited since
		applied: (values: Partial<T>) =>
			update(scope, (current) => withoutApplied(current as Partial<T>, values)),
		// Replaces the whole draft, for a screen that keeps only some changes
		replace: (values: Partial<T>) => update(scope, () => ({ ...values })),
	};
};

type Draft<T extends Values> = ReturnType<typeof useDraft<T>>;

/**
 * Saves the draft's changes to `keys` as soon as they are made: switches and
 * selects, which need no Apply. `save` reports its own failures; what it could
 * not save goes back to how it was. Returns how many other changes wait to be
 * applied.
 */
const useInstantSave = <T extends Values>(
	draft: Draft<T>,
	keys: readonly (keyof T)[],
	save: (changes: Partial<T>) => Promise<void>,
): number => {
	const changes = Object.fromEntries(
		Object.entries(draft.changes).filter(([key]) => keys.includes(key)),
	) as Partial<T>;
	const count = Object.keys(changes).length;
	const saving = useRef(false);
	// Looks again once a save ended: another change may have come meanwhile
	const [, setSaves] = useState(0);
	useEffect(() => {
		if (!count || saving.current) return;
		saving.current = true;
		save(changes).finally(() => {
			saving.current = false;
			draft.applied(changes);
			setSaves((saves) => saves + 1);
		});
	});
	return draft.count - count;
};

interface PendingBarProps {
	count: number;
	applying: boolean;
	// Applying is not possible right now (the game is running, say)
	blocked?: boolean;
	onDiscard: () => void;
	onApply: () => void;
}

/** Floats at the bottom of a settings screen while it has unapplied changes. */
const PendingBar = ({
	count,
	applying,
	blocked,
	onDiscard,
	onApply,
}: PendingBarProps) => {
	const t = useTranslations();
	// The bar goes once everything is applied, which can't be seen by all
	const wasApplying = useRef(applying);
	useEffect(() => {
		if (wasApplying.current && !applying && !count)
			announce(t("a11y.settings_applied"));
		wasApplying.current = applying;
	}, [applying, count, t]);
	if (!count) return null;
	return (
		<div className="sticky bottom-3 z-10 flex flex-row items-center justify-between gap-3 rounded-card border border-line-overlay bg-raised py-2 pr-2 pl-3.5 shadow-(--shadow-float) animate-rise-in">
			<span className="text-[13px] text-fg-soft tabular-nums">
				{t("settings.mods.pending", { count })}
			</span>
			<div className="flex flex-row items-center gap-1.5">
				<Button
					variant="ghost"
					size="sm"
					disabled={applying}
					onClick={onDiscard}
				>
					{t("settings.mods.discard")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					disabled={applying || blocked}
					onClick={onApply}
				>
					{applying ? (
						<Spinner className="size-4 fill-on-accent text-on-accent/25" />
					) : (
						<RiCheckLine />
					)}
					{applying ? t("settings.mods.applying") : t("settings.mods.apply")}
				</Button>
			</div>
		</div>
	);
};

export {
	draftScope,
	launcherDraftScope,
	PendingBar,
	useDraft,
	useHasDraft,
	useInstantSave,
	useLeaveSettings,
};
