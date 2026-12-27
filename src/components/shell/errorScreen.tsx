import { RiFolderOpenLine, RiRestartLine } from "@remixicon/react";
import { relaunch } from "@tauri-apps/plugin-process";
import {
	Component,
	type ErrorInfo,
	type ReactNode,
	useEffect,
	useState,
} from "react";
import Button from "#components/ui/button.js";
import { invokeCommand, toLauncherError } from "#lib/core/errors.js";
import { errorMessage, translate } from "#lib/core/i18n.js";
import { openLogsFolder } from "#lib/launch/game.js";
import { hideSplash } from "#lib/system/splash.js";

/** An error's name, message and stack, whatever was thrown. */
const errorDetails = (error: unknown): string => {
	if (!(error instanceof Error)) return String(error);
	const title = `${error.name}: ${error.message}`;
	// Chromium's stack starts with the title, WebKit's does not
	return error.stack?.startsWith(title)
		? error.stack
		: [title, error.stack].filter(Boolean).join("\n");
};

/**
 * What shows in place of the launcher once its page failed. Everything the
 * page had is gone, the providers too, so it uses none of them. It restarts
 * the whole launcher rather than the page: a download the backend is in the
 * middle of would go on beside the one the new page starts.
 */
const ErrorScreen = ({
	error,
	logged,
}: {
	error: unknown;
	logged: boolean;
}) => {
	const [failure, setFailure] = useState<string>();
	// It may have failed while still loading
	useEffect(hideSplash, []);
	const run = (action: () => Promise<void>) => () => {
		setFailure(undefined);
		action().catch((err) => {
			const { key, params } = toLauncherError(err);
			setFailure(errorMessage(translate, key, params));
		});
	};

	return (
		<main className="flex h-screen flex-col items-center justify-center-safe overflow-y-auto p-6 font-body">
			<div role="alert" className="flex w-full max-w-xl flex-col gap-4">
				<div className="flex flex-col gap-1.5">
					<h1 className="type-heading text-xl text-fg-strong">
						{translate("crash.title")}
					</h1>
					<p className="text-sm leading-5 text-fg-muted">
						{translate("crash.hint")}
					</p>
					{logged && (
						<p className="text-sm leading-5 text-fg-muted">
							{translate("crash.logged")}
						</p>
					)}
				</div>
				<div className="flex flex-row flex-wrap gap-2">
					<Button variant="primary" onClick={run(relaunch)}>
						<RiRestartLine />
						{translate("crash.restart")}
					</Button>
					<Button onClick={run(openLogsFolder)}>
						<RiFolderOpenLine />
						{translate("crash.logs")}
					</Button>
				</div>
				{failure && <p className="text-[13px] text-danger-fg">{failure}</p>}
				<details className="text-[13px] text-fg-subtle">
					<summary className="cursor-pointer rounded-field outline-none focus-visible:ring-2 focus-visible:ring-focus/60">
						{translate("crash.details")}
					</summary>
					<pre className="mt-2 max-h-60 overflow-auto rounded-field border border-line-field bg-well p-3 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-fg-soft select-text">
						{errorDetails(error)}
					</pre>
				</details>
			</div>
		</main>
	);
};

interface ErrorBoundaryState {
	// In an object, as anything can be thrown, undefined too
	failed?: { error: unknown };
	logged: boolean;
}

/**
 * Catches an error that would leave the window empty: without it React takes
 * the whole page down. The error goes to the launcher's log
 * (src-tauri/src/system/crash_log.rs) and the error screen shows.
 */
class ErrorBoundary extends Component<
	{ children: ReactNode },
	ErrorBoundaryState
> {
	state: ErrorBoundaryState = { logged: false };

	static getDerivedStateFromError(error: unknown) {
		return { failed: { error } };
	}

	componentDidCatch(error: unknown, { componentStack }: ErrorInfo) {
		const text = `Page error at ${window.location.pathname}\n${errorDetails(error)}\nComponents:${componentStack ?? " unknown"}`;
		invokeCommand("log_page_error", { text })
			.then(() => this.setState({ logged: true }))
			.catch((err) => console.error("Logging the error failed:", err));
	}

	render() {
		const { failed, logged } = this.state;
		return failed ? (
			<ErrorScreen error={failed.error} logged={logged} />
		) : (
			this.props.children
		);
	}
}

export default ErrorBoundary;
