import {
	RiCheckLine,
	RiFileCopyLine,
	RiFolderOpenLine,
} from "@remixicon/react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import Select from "#components/ui/select.js";
import Spinner from "#components/ui/spinner.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { openLogsFolder } from "#lib/launch/game.js";
import { gameLog, LAUNCHER_LOG, listLogs, readLog } from "#lib/system/logs.js";
import type { LibraryEntry } from "#schema/library.js";

const LOG_DIALOG = "log-dialog";
const COPIED_MS = 2000;

/** One log, or all of them to pick from. */
interface ShownLog {
	log?: string;
	// What it is the log of
	name?: string;
}

// What the dialog shows: any page opens the one dialog
let shown: ShownLog | undefined;
const listeners = new Set<() => void>();
const publish = (next: ShownLog | undefined) => {
	shown = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Shows a log; without one, the newest, with the others to pick. */
const openLog = (log: ShownLog = {}) => {
	publish({ ...log });
	openDialog(LOG_DIALOG);
};

/** What a log is of: its game with the version, or the launcher. */
const logName = (log: string, entries: LibraryEntry[]): string => {
	if (log === LAUNCHER_LOG) return BRAND.name;
	const entry = entries.find(
		({ appId, instanceId }) => gameLog(appId, instanceId) === log,
	);
	return entry
		? `${entry.appName} (${entry.instanceName ?? entry.instanceId})`
		: log;
};

/** Reads a log, and copies it to pass on. Mounted once, in the app. */
const LogDialog = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { entries } = useLibrary();
	const opened = useSyncExternalStore(subscribe, () => shown);
	const [logs, setLogs] = useState<string[]>([]);
	const [log, setLog] = useState<string>();
	// null: there is none
	const [text, setText] = useState<string | null>();
	const [copied, setCopied] = useState(false);
	const box = useRef<HTMLPreElement>(null);

	// biome-ignore lint/correctness/useExhaustiveDependencies: read once each time it is opened
	useEffect(() => {
		setLogs([]);
		setText(undefined);
		setLog(opened?.log);
		if (!opened || opened.log) return;
		let live = true;
		listLogs()
			.then((found) => {
				if (!live) return;
				setLogs(found.map(({ name }) => name));
				setLog(found[0]?.name);
				if (!found.length) setText(null);
			})
			.catch((err) => {
				if (!live) return;
				setText(null);
				showError(err);
			});
		return () => {
			live = false;
		};
	}, [opened]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: `opened` reads the log again, which may have grown
	useEffect(() => {
		setCopied(false);
		if (!log) return;
		setText(undefined);
		let live = true;
		readLog(log)
			.then((found) => live && setText(found))
			.catch((err) => {
				if (!live) return;
				setText(null);
				showError(err);
			});
		return () => {
			live = false;
		};
	}, [opened, log]);

	// What went wrong is at the end
	useEffect(() => {
		if (text && box.current) box.current.scrollTop = box.current.scrollHeight;
	}, [text]);

	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [copied]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(text ?? "");
			setCopied(true);
		} catch (err) {
			await showError(err);
		}
	};

	return (
		<Dialog
			id={LOG_DIALOG}
			width="xl"
			title={
				opened?.name
					? t("logs.of_game", { name: opened.name })
					: t("logs.title")
			}
			description={t("logs.hint")}
			onClose={() => publish(undefined)}
		>
			{logs.length > 1 && (
				<Select
					aria-label={t("logs.pick")}
					value={log}
					options={logs.map((name) => ({
						value: name,
						label: logName(name, entries),
					}))}
					onChange={setLog}
				/>
			)}
			{text ? (
				// Focusable, so the keyboard scrolls it
				<pre
					ref={box}
					// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region
					tabIndex={0}
					className="h-[50dvh] overflow-auto rounded-field border border-line-field bg-well p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-fg-soft outline-none select-text focus-visible:ring-2 focus-visible:ring-focus/60"
				>
					{text}
				</pre>
			) : (
				<p className="flex min-h-24 flex-row items-center justify-center text-[13px] text-fg-subtle">
					{text === undefined ? (
						<Spinner className="size-5 fill-spinner text-spinner-track" />
					) : (
						t("logs.none")
					)}
				</p>
			)}
			<div className="flex flex-row flex-wrap justify-end gap-2">
				<Button
					onClick={() => {
						openLogsFolder().catch((err) => showError(err));
					}}
				>
					<RiFolderOpenLine />
					{t("settings.launcher.logs.open")}
				</Button>
				<Button variant="primary" disabled={!text} onClick={copy}>
					{copied ? <RiCheckLine /> : <RiFileCopyLine />}
					<span aria-live="polite">
						{copied ? t("logs.copied") : t("logs.copy")}
					</span>
				</Button>
			</div>
		</Dialog>
	);
};

export { LogDialog, logName, openLog };
