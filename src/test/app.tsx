import { cleanup, configure, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, vi } from "vitest";
import { type BackendOptions, mockBackend } from "#/test/backend.js";

// What a page shows in the end, however busy the machine is
configure({ asyncUtilTimeout: 10_000 });

// The timers a launcher started, so none of an earlier one is left to write
// into the next one's files
const timers = new Set<ReturnType<typeof setTimeout>>();
for (const name of ["setTimeout", "setInterval"] as const) {
	const start = globalThis[name] as (
		...args: unknown[]
	) => ReturnType<typeof setTimeout>;
	Object.assign(globalThis, {
		[name]: (...args: unknown[]) => {
			const timer = start(...args);
			timers.add(timer);
			return timer;
		},
	});
}
const stopTimers = () => {
	for (const timer of timers) clearTimeout(timer);
	timers.clear();
};

/** Ends the launcher shown before, as closing it would. */
const closeApp = async () => {
	cleanup();
	stopTimers();
	// What it was in the middle of ends over its own backend
	await new Promise((resolve) => setTimeout(resolve, 0));
	stopTimers();
};

// The last one too: React would go on updating it after its window is gone
afterAll(closeApp);

/**
 * Shows the whole launcher at an address, over a stand-in backend. Each call
 * starts it afresh, as a restart would. The test file needs
 * `// @vitest-environment happy-dom` as its first line.
 */
const renderApp = async (path: string, options: BackendOptions = {}) => {
	await closeApp();
	vi.resetModules();
	const backend = mockBackend(options);
	// happy-dom shows closed dialogs, which a browser's own style hides
	const style = document.createElement("style");
	style.textContent = "dialog:not([open]) { display: none; }";
	document.head.replaceChildren(style);
	window.history.replaceState(null, "", path);
	const { default: App } = await import("#/app.js");
	const user = userEvent.setup();
	const view = render(<App />);
	return { ...view, backend, user, screen };
};

export { renderApp };
