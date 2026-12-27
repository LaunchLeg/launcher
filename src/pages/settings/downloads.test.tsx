// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import { folderOf, games, installed } from "#/test/games.js";

afterEach(() => vi.restoreAllMocks());

const job = (appId: string, settings: object = {}) => ({
	kind: "install",
	appId,
	instanceId: "main",
	installDir: folderOf(appId),
	done: [],
	paused: false,
	...settings,
});

/** The Downloads page with these jobs left from the last run. */
const show = async (
	jobs: object[],
	{ commands, ...options }: BackendOptions = {},
) => {
	const running = new Map<string, (error: unknown) => void>();
	const app = await renderApp("/settings/downloads", {
		registry: games,
		preferences: { continueDownloads: true },
		files: {
			...installed("alpha"),
			...installed("beta"),
			...installed("gamma"),
			"C:\\Config\\downloads.json": { version: 1, jobs },
		},
		commands: {
			// Runs until it is stopped
			download_file: (args) =>
				new Promise((_, reject) =>
					running.set(String(args.downloadId), reject),
				),
			cancel_download: (args) =>
				running.get(String(args.downloadId))?.({
					key: "errors.download.cancelled",
					values: {},
				}),
			...commands,
		},
		...options,
	});
	/** The folders whose downloads started, in order. */
	const started = () =>
		app.backend.callsOf("download_file").map(({ dir }) => dir);
	/** The games in the queue, in order. */
	const queued = () =>
		app.screen
			.queryAllByTitle(/^C:\\Games\\\w+\\main$/)
			.map((folder) => folder.textContent?.split("\\")[2]);
	return { ...app, started, queued };
};

test("says when nothing is downloading", async () => {
	const { screen } = await show([]);
	expect(await screen.findByText("Nothing is downloading.")).toBeTruthy();
	expect(screen.queryByText("Time left")).toBeNull();
});

test("shows what runs and what waits", async () => {
	const { screen, queued, started } = await show([job("alpha"), job("beta")]);
	expect(await screen.findByText("2 items")).toBeTruthy();
	await waitFor(() => expect(started()).toEqual([folderOf("alpha")]));
	expect(queued()).toEqual(["alpha", "beta"]);
	expect(screen.getByText("Queued (2 / 2)")).toBeTruthy();
	expect(screen.getAllByText("Game files")).toHaveLength(2);
	expect(screen.getByText("Time left")).toBeTruthy();
});

test("pauses a game, which lets the next one run, and resumes it", async () => {
	const { screen, user, started } = await show([job("alpha"), job("beta")]);
	await waitFor(() => expect(started()).toEqual([folderOf("alpha")]));
	await user.click(screen.getByRole("button", { name: "Pause: Alpha" }));
	expect(await screen.findByText("Paused")).toBeTruthy();
	await waitFor(() =>
		expect(started()).toEqual([folderOf("alpha"), folderOf("beta")]),
	);
	await user.click(screen.getByRole("button", { name: "Resume: Alpha" }));
	expect(
		await screen.findByRole("button", { name: "Pause: Alpha" }),
	).toBeTruthy();
	expect(screen.queryByText("Paused")).toBeNull();
});

test("pauses and resumes everything", async () => {
	const { screen, user, started } = await show([job("alpha"), job("beta")]);
	await waitFor(() => expect(started()).toHaveLength(1));
	await user.click(screen.getByRole("button", { name: "Pause all" }));
	expect(await screen.findAllByText("Paused")).toHaveLength(2);
	expect(screen.queryByText("Time left")).toBeNull();
	await user.click(screen.getByRole("button", { name: "Resume all" }));
	await waitFor(() => expect(started()).toHaveLength(2));
	expect(screen.queryByText("Paused")).toBeNull();
});

test("moves a game up and down the queue", async () => {
	const { screen, user, queued } = await show([
		job("alpha", { paused: true }),
		job("beta", { paused: true }),
		job("gamma", { paused: true }),
	]);
	await waitFor(() => expect(queued()).toEqual(["alpha", "beta", "gamma"]));
	await user.click(screen.getByRole("button", { name: "Move up: Gamma" }));
	expect(queued()).toEqual(["alpha", "gamma", "beta"]);
	await user.click(screen.getByRole("button", { name: "Move down: Alpha" }));
	expect(queued()).toEqual(["gamma", "alpha", "beta"]);
	await user.click(
		screen.getByRole("button", { name: "Move to the front: Beta" }),
	);
	expect(queued()).toEqual(["beta", "gamma", "alpha"]);
	// Nothing is before the first one
	const up = screen.getByRole("button", { name: "Move up: Beta" });
	expect(up.getAttribute("aria-disabled")).toBe("true");
});

test("cancels a game's downloads once it is confirmed", async () => {
	const { screen, user, backend, queued, started } = await show([
		job("alpha"),
		job("beta"),
	]);
	await waitFor(() => expect(started()).toHaveLength(1));
	const cancel = () => screen.getAllByTitle("Cancel download")[0];
	await user.click(cancel());
	const dialog = await screen.findByRole("dialog", {
		name: "Cancel downloading Alpha?",
	});
	await user.click(
		within(dialog).getByRole("button", { name: "Keep downloading" }),
	);
	expect(queued()).toEqual(["alpha", "beta"]);

	await user.click(cancel());
	await user.click(
		await screen.findByRole("button", { name: "Cancel download" }),
	);
	await waitFor(() => expect(queued()).toEqual(["beta"]));
	await waitFor(() => expect(started()).toHaveLength(2));
	expect(backend.callsOf("cancel_download")).toHaveLength(1);
	expect(backend.callsOf("uninstall_instance")).toEqual([]);
});

test("keeps a failed download with its reason until it is retried", async () => {
	const {
		screen,
		user,
		started,
		backend: _b,
	} = await show([
		job("alpha", { error: { key: "errors.download.http_failed" } }),
	]);
	expect((await screen.findByRole("alert")).textContent).toContain(
		"The server did not send the file.",
	);
	expect(screen.getByText("Failed")).toBeTruthy();
	expect(started()).toEqual([]);
	await user.click(screen.getByRole("button", { name: "Retry" }));
	await waitFor(() => expect(started()).toEqual([folderOf("alpha")]));
	expect(screen.queryByRole("alert")).toBeNull();
});

test("lists a download that fails now", async () => {
	const { screen } = await show([job("alpha")], {
		commands: {
			download_file: () => {
				throw { key: "errors.download.http_failed", values: {} };
			},
		},
	});
	expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
	expect(screen.getByText("1 item")).toBeTruthy();
});

test("keeps what went through the queue in the history", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const { screen, user, backend, started } = await show(
		[job("alpha"), job("beta"), job("gamma")],
		{
			commands: {
				download_file: ({ dir }) => {
					if (dir === folderOf("alpha")) return null;
					if (dir === folderOf("beta"))
						throw { key: "errors.download.http_failed", values: {} };
					return new Promise(() => {});
				},
			},
		},
	);
	await waitFor(() => expect(started()).toHaveLength(3));
	const tab = await screen.findByRole("tab", { name: "History" });
	await user.click(tab);
	const rows = () =>
		within(screen.getByRole("tabpanel"))
			.queryAllByRole("listitem")
			.map((row) => row.textContent);
	await waitFor(() => expect(rows()).toHaveLength(2));
	expect(rows()[0]).toContain("Beta");
	expect(rows()[0]).toContain("The server did not send the file.");
	expect(rows()[1]).toContain("Alpha");
	expect(rows()[1]).toContain("Game files");
	expect(rows()[1]).toContain("Finished");
	const saved = "C:\\Config\\download-history.json";
	await waitFor(() => expect(backend.files.exists(saved)).toBe(true));

	await user.click(screen.getByRole("button", { name: "Clear history" }));
	expect(await screen.findByText("Nothing has downloaded yet.")).toBeTruthy();
	await waitFor(() => expect(backend.files.exists(saved)).toBe(false));
});

test("shows the drives and whether what waits fits", async () => {
	const { screen } = await show([job("alpha")], {
		commands: {
			download_file: (args) => {
				(args.channel as { onmessage: (message: unknown) => void }).onmessage({
					event: "downloadStarted",
					data: { totalBytes: 4096 },
				});
				return new Promise(() => {});
			},
			activity_stats: () => ({
				network: { received: 0, sent: 0 },
				disk: null,
				drives: [
					{
						mount: "C:\\",
						name: "System",
						fileSystem: "NTFS",
						removable: false,
						totalSpace: 8192,
						availableSpace: 1024,
						paths: [folderOf("alpha")],
					},
				],
			}),
		},
	});
	expect(await screen.findByText("System (C:\\)")).toBeTruthy();
	expect(screen.getByText("Downloads go here")).toBeTruthy();
	expect(await screen.findByText(/^Not enough space/)).toBeTruthy();
	expect(screen.getByText("0.0%")).toBeTruthy();
});

test("points at the first group of a page that fits whole", async () => {
	// The groups below one another; nothing scrolls here
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		function (this: HTMLElement) {
			const groups = [
				...document.querySelectorAll("section[data-settings-section]"),
			];
			return new DOMRect(0, groups.indexOf(this) * 200, 0, 0);
		},
	);
	const { screen } = await renderApp("/settings/launcher", { registry: games });
	const index = await screen.findByRole("navigation", { name: "On this page" });
	const [first, ...others] = within(index).getAllByRole("button");
	await waitFor(() =>
		expect(first.getAttribute("aria-current")).toBe("location"),
	);
	for (const other of others)
		expect(other.getAttribute("aria-current")).toBeNull();
});
