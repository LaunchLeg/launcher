import {
	RiErrorWarningLine,
	RiPlayLine,
	RiStopLine,
	RiTerminalBoxLine,
} from "@remixicon/react";
import { Channel } from "@tauri-apps/api/core";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import ProgramReview from "#components/patches/programReview.js";
import ScriptText from "#components/patches/scriptText.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import Spinner from "#components/ui/spinner.js";
import BRAND from "#lib/core/brand.js";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import {
	cancelledError,
	isCancelled,
	runCancellable,
} from "#lib/download/index.js";
import {
	findPrograms,
	type Program,
	programArgs,
	programSucceeded,
} from "#lib/patches/program.js";
import type { ScriptRequest } from "#lib/patches/run.js";
import type { ProgramTask, ScriptTask } from "#schema/registry.js";

/*
 * Scripts a registry runs after a download (see lib/patches/run). A script is
 * someone else's code running with the user's rights, so before one first
 * runs for an instance it is shown in full, with who it comes from, and runs
 * only once the user agrees. The agreement is kept by the script's hash in
 * the instance's library entry; a changed script is asked about again.
 * While it runs, its output shows in a terminal view, and it can be stopped,
 * which stops the downloads into that folder too.
 * A program, such as an installer, can't be shown in full, so it is asked
 * about before every run. When the registry doesn't name its file, the user
 * picks or confirms the one the launcher found. It has a window of its own,
 * so the dialog only waits for it to close.
 */

interface ScriptManager {
	/**
	 * Runs a script or program a download asks for: see RunScript. `stop` cancels the
	 * downloads going into the instance folder, the script's own included.
	 */
	runScript: (request: ScriptRequest, stop: () => void) => Promise<boolean>;
}

const DIALOG_ID = "script-dialog";

// Lines kept in the terminal view; older ones are dropped
const MAX_LINES = 5000;

// patches::script::ScriptInfo
interface ScriptInfo {
	runnable: boolean;
	content: string;
	hash: string;
}

// patches::script::ScriptEvent
type ScriptEvent =
	| { event: "started"; data: { command: string } }
	| { event: "output"; data: { stream: "stdout" | "stderr"; line: string } }
	| { event: "exited"; data: { code: number | null } };

interface Line {
	id: number;
	stream: "stdout" | "stderr" | "command";
	text: string;
}

type Phase =
	| { name: "review" }
	| { name: "running" }
	| { name: "done" }
	| { name: "failed"; code: number | null }
	| { name: "stopped" };

interface Shown {
	appName: string;
	registryName?: string;
	// What runs: a script and its text, or the programs to pick from
	run:
		| { kind: "script"; script: ScriptTask; content: string }
		| { kind: "program"; named: boolean; programs: Program[]; args: string[] };
	phase: Phase;
}

const ScriptContext = createContext<ScriptManager | undefined>(undefined);

export const ScriptProvider = ({ children }: { children: ReactNode }) => {
	const t = useTranslations();
	const { entries, updateEntry } = useLibrary();
	const { registryOf } = useRegistry();
	// Scripts run long after they were queued: read the current lists
	const entriesRef = useRef(entries);
	entriesRef.current = entries;
	const registryOfRef = useRef(registryOf);
	registryOfRef.current = registryOf;

	const [shown, setShown] = useState<Shown | null>(null);
	const [lines, setLines] = useState<Line[]>([]);
	// The user's answer to the script or program under review: undefined to
	// run nothing
	const decision = useRef<
		((answer: Program | "script" | undefined) => void) | null
	>(null);
	// Stops the running script, through the download manager
	const stopRunning = useRef<(() => void) | null>(null);
	// One script at a time, in the order they were asked for
	const chain = useRef<Promise<unknown>>(Promise.resolve());

	// Output arrives a line at a time; it is shown in batches
	const pending = useRef<Line[]>([]);
	const flushTimer = useRef<number | undefined>(undefined);
	const nextLine = useRef(0);
	const flush = useCallback(() => {
		flushTimer.current = undefined;
		const added = pending.current;
		pending.current = [];
		if (added.length)
			setLines((current) => [...current, ...added].slice(-MAX_LINES));
	}, []);
	const pushLine = useCallback(
		(stream: Line["stream"], text: string) => {
			pending.current.push({ id: nextLine.current++, stream, text });
			flushTimer.current ??= window.setTimeout(flush, 50);
		},
		[flush],
	);
	useEffect(() => () => window.clearTimeout(flushTimer.current), []);

	const setPhase = useCallback(
		(phase: Phase) => setShown((current) => current && { ...current, phase }),
		[],
	);

	// Opens the dialog for a script or program
	const show = useCallback(
		(request: ScriptRequest, run: Shown["run"], phase: Phase) => {
			const entry = entriesRef.current.find(
				(e) =>
					e.installPath === request.installDir &&
					e.instanceId === request.instanceId,
			);
			window.clearTimeout(flushTimer.current);
			flushTimer.current = undefined;
			pending.current = [];
			setLines([]);
			setShown({
				appName: entry?.appName ?? request.instanceId,
				registryName: BRAND.customRegistries
					? entry && registryOfRef.current(entry.appId)?.name
					: undefined,
				run,
				phase,
			});
			openDialog(DIALOG_ID);
		},
		[],
	);

	// Waits for the user's answer. Declining cancels: without the script or
	// program the instance isn't complete, so nothing else goes into the
	// folder either.
	const ask = useCallback(async (stop: () => void, signal?: AbortSignal) => {
		const answer = await new Promise<Program | "script" | undefined>(
			(resolve) => {
				decision.current = resolve;
				signal?.addEventListener("abort", () => resolve(undefined), {
					once: true,
				});
			},
		);
		decision.current = null;
		if (answer && !signal?.aborted) return answer;
		closeDialog(DIALOG_ID);
		stop();
		throw cancelledError();
	}, []);

	const runProgram = useCallback(
		async (request: ScriptRequest, task: ProgramTask, stop: () => void) => {
			const { installDir, signal } = request;
			if (signal?.aborted) throw cancelledError();
			const programs = await findPrograms(installDir, task);
			if (!programs) return false;
			if (signal?.aborted) throw cancelledError();
			const args = programArgs(task, installDir);
			show(
				request,
				{ kind: "program", named: !!task.file, programs, args },
				{ name: "review" },
			);
			const program = await ask(stop, signal);
			if (program === "script") return false;
			stopRunning.current = stop;
			setPhase({ name: "running" });
			try {
				const code = await runCancellable<number>(
					"run_program",
					{ dir: installDir, file: program.path, args, stamp: program.stamp },
					request.id,
					signal,
				);
				if (!programSucceeded(code))
					throw new LauncherError(
						"errors.program.failed",
						`${program.path} exited with code ${code}`,
						{ file: program.path, code },
					);
				return true;
			} finally {
				// It showed what it did in its own window: nothing is left to see
				stopRunning.current = null;
				closeDialog(DIALOG_ID);
			}
		},
		[ask, setPhase, show],
	);

	const runOne = useCallback(
		async (request: ScriptRequest, stop: () => void) => {
			const { script, signal } = request;
			if (script.kind === "program") return runProgram(request, script, stop);
			if (signal?.aborted) throw cancelledError();
			const info = await invokeCommand<ScriptInfo>("prepare_script", {
				dir: request.installDir,
				script,
			});
			// No shell for it on this system: the registry gives another script
			// for it, or it isn't needed here
			if (!info.runnable) return false;
			if (signal?.aborted) throw cancelledError();

			const entry = entriesRef.current.find(
				(e) =>
					e.installPath === request.installDir &&
					e.instanceId === request.instanceId,
			);
			const approved = !!entry?.approvedScripts?.includes(info.hash);
			show(
				request,
				{ kind: "script", script, content: info.content },
				{ name: approved ? "running" : "review" },
			);

			if (!approved) {
				await ask(stop, signal);
				// Before anything is waited for: a dialog closed from here on
				// opens again, so the script never runs out of sight
				stopRunning.current = stop;
				setPhase({ name: "running" });
				if (entry)
					await updateEntry(entry.appId, entry.instanceId, (current) => ({
						approvedScripts: [
							...new Set([...(current.approvedScripts ?? []), info.hash]),
						],
					})).catch((err) =>
						console.warn("Remembering the script failed:", err),
					);
			}

			stopRunning.current = stop;
			const channel = new Channel<ScriptEvent>();
			channel.onmessage = (message) => {
				switch (message.event) {
					case "started":
						pushLine("command", `> ${message.data.command}`);
						break;
					case "output":
						pushLine(message.data.stream, message.data.line);
						break;
				}
			};
			try {
				const code = await runCancellable<number | null>(
					"run_script",
					{
						dir: request.installDir,
						script,
						hash: info.hash,
						channel,
					},
					request.id,
					signal,
				);
				if (code !== 0) {
					setPhase({ name: "failed", code });
					throw new LauncherError(
						"errors.script.failed",
						`The script exited with code ${code ?? "?"}`,
						{ code: code ?? "?" },
					);
				}
				setPhase({ name: "done" });
				return true;
			} catch (err) {
				if (isCancelled(err)) setPhase({ name: "stopped" });
				else
					setShown((current) =>
						current && current.phase.name === "running"
							? { ...current, phase: { name: "failed", code: null } }
							: current,
					);
				throw err;
			} finally {
				stopRunning.current = null;
				flush();
			}
		},
		[ask, flush, pushLine, runProgram, setPhase, show, updateEntry],
	);

	const runScript = useCallback<ScriptManager["runScript"]>(
		(request, stop) => {
			const run = chain.current.then(() => runOne(request, stop));
			chain.current = run.catch(() => {});
			return run;
		},
		[runOne],
	);

	// Closed while asking: the same as declining. A running script keeps its
	// view open (Chromium closes a dialog on a second Escape even when the
	// first was refused), so it can still be watched and stopped.
	const onClose = () => {
		decision.current?.(undefined);
		if (stopRunning.current) openDialog(DIALOG_ID);
		else setShown(null);
	};

	// Follows the output while the view is scrolled to its end
	const terminal = useRef<HTMLPreElement>(null);
	const following = useRef(true);
	useLayoutEffect(() => {
		const view = terminal.current;
		if (view && following.current && lines.length)
			view.scrollTop = view.scrollHeight;
	}, [lines]);

	const phase = shown?.phase.name;
	const run = shown?.run;
	const isProgram = run?.kind === "program";
	const running = phase === "running";

	const title =
		phase === "review"
			? isProgram
				? t("programs.review.title")
				: t("scripts.review.title")
			: phase === "running"
				? isProgram
					? t("programs.running.title")
					: t("scripts.running.title")
				: phase === "failed"
					? t("scripts.failed.title")
					: phase === "stopped"
						? t("scripts.stopped.title")
						: t("scripts.done.title");

	return (
		<ScriptContext value={{ runScript }}>
			{children}
			<Dialog
				id={DIALOG_ID}
				width="xl"
				title={title}
				description={
					shown &&
					(phase === "review"
						? isProgram
							? t("programs.review.description", { app: shown.appName })
							: t("scripts.review.description", { app: shown.appName })
						: shown.appName)
				}
				dismissible={!running}
				onClose={onClose}
			>
				{run?.kind === "program" && phase === "review" && (
					<ProgramReview
						named={run.named}
						programs={run.programs}
						args={run.args}
						registryName={shown?.registryName}
						onAnswer={(program) => decision.current?.(program)}
					/>
				)}
				{isProgram && running && (
					<div className="flex flex-row items-center justify-between gap-3">
						<span className="flex min-w-0 flex-row items-center gap-2 text-[13px] leading-5 text-fg-subtle">
							<Spinner className="size-3.5 shrink-0 fill-spinner text-spinner-track" />
							{t("programs.running.text")}
						</span>
						<Button
							variant="destructive"
							onClick={() => stopRunning.current?.()}
						>
							<RiStopLine />
							{t("scripts.stop")}
						</Button>
					</div>
				)}
				{shown && run?.kind === "script" && phase === "review" && (
					<>
						<div className="flex flex-row gap-2.5 rounded-field border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px] leading-5 text-fg">
							<RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning" />
							<span>
								{t("scripts.review.warning")} {t("scripts.review.other_files")}
							</span>
						</div>
						<ScriptText
							script={run.script}
							content={run.content}
							registryName={shown.registryName}
						/>
						<div className="flex flex-row items-center justify-between gap-3">
							<span className="text-xs text-fg-subtle">
								{t("scripts.review.remember")}
							</span>
							<div className="flex shrink-0 flex-row gap-2">
								<Button onClick={() => decision.current?.(undefined)}>
									{t("scripts.review.decline")}
								</Button>
								<Button
									variant="danger"
									onClick={() => decision.current?.("script")}
								>
									<RiPlayLine />
									{t("scripts.review.run")}
								</Button>
							</div>
						</div>
					</>
				)}
				{shown && !isProgram && phase !== "review" && (
					<>
						<pre
							ref={terminal}
							onScroll={(event) => {
								const view = event.currentTarget;
								following.current =
									view.scrollHeight - view.scrollTop - view.clientHeight < 24;
							}}
							className="h-[min(20rem,45dvh)] overflow-auto rounded-field border border-line-field bg-well p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all text-fg-soft"
						>
							{lines.length ? (
								lines.map((line) => (
									<div
										key={line.id}
										className={
											line.stream === "stderr"
												? "text-danger-fg"
												: line.stream === "command"
													? "text-fg-faint"
													: undefined
										}
									>
										{line.text || " "}
									</div>
								))
							) : (
								<span className="text-fg-faint">
									{t("scripts.output.empty")}
								</span>
							)}
						</pre>
						<div className="flex flex-row items-center justify-between gap-3">
							<span
								className={`flex flex-row items-center gap-2 text-[13px] ${phase === "failed" ? "text-danger-fg" : "text-fg-subtle"}`}
							>
								{running ? (
									<Spinner className="size-3.5 fill-spinner text-spinner-track" />
								) : (
									<RiTerminalBoxLine className="size-4" />
								)}
								{shown.phase.name === "failed"
									? t("scripts.status.failed", {
											code: shown.phase.code ?? "?",
										})
									: t(`scripts.status.${shown.phase.name}`)}
							</span>
							{running ? (
								<Button
									variant="destructive"
									onClick={() => stopRunning.current?.()}
								>
									<RiStopLine />
									{t("scripts.stop")}
								</Button>
							) : (
								<Button onClick={() => closeDialog(DIALOG_ID)}>
									{t("scripts.close")}
								</Button>
							)}
						</div>
					</>
				)}
			</Dialog>
		</ScriptContext>
	);
};

export const useScripts = () => {
	const context = useContext(ScriptContext);
	if (!context)
		throw new LauncherError(
			"errors.script.manager_not_found",
			"useScripts must be used within ScriptProvider",
		);
	return context;
};
