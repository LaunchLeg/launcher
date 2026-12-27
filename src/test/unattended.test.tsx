// @vitest-environment happy-dom
import { act, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

/* Downloads nobody watches: see components/download/unattended */

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const job = (appId: string) => ({
	kind: "install",
	appId,
	instanceId: "main",
	installDir: folderOf(appId),
	done: [],
	paused: false,
});

/** The Downloads page with two games being downloaded, one by one. */
const show = async (preferences: object = {}) => {
	const running: {
		id: string;
		finish: (value: unknown) => void;
		fail: (error: unknown) => void;
	}[] = [];
	let see: (keys: string[]) => void = () => {};
	const app = await renderApp("/settings/downloads", {
		registry: games,
		preferences: { continueDownloads: true, ...preferences },
		files: {
			...installed("alpha"),
			...installed("beta"),
			"C:\\Config\\downloads.json": {
				version: 1,
				jobs: [job("alpha"), job("beta")],
			},
		},
		commands: {
			download_file: (args) =>
				new Promise((finish, fail) =>
					running.push({ id: String(args.downloadId), finish, fail }),
				),
			cancel_download: (args) =>
				running
					.find(({ id }) => id === args.downloadId)
					?.fail({ key: "errors.download.cancelled", values: {} }),
			watch_games: (args) => {
				see = (args.channel as { onmessage: typeof see }).onmessage;
			},
		},
	});
	await waitFor(() => expect(running).toHaveLength(1));
	return {
		...app,
		running,
		/** The watcher sees these games running. */
		play: (...appIds: string[]) =>
			act(async () => see(appIds.map((id) => `${id}/main`))),
		awake: () => app.backend.callsOf("keep_awake").at(-1)?.on,
	};
};

const pick = async (
	{ screen, user }: Awaited<ReturnType<typeof show>>,
	label: string,
	option: string,
) => {
	await user.click(await screen.findByLabelText(label));
	await user.click(screen.getByRole("option", { name: option }));
};

/** Goes to the settings of the downloads, by the page's own way there. */
const openSettings = async ({
	screen,
	user,
}: Awaited<ReturnType<typeof show>>) =>
	user.click(await screen.findByRole("button", { name: "Open settings" }));

const network = (online: boolean) =>
	act(async () => {
		vi.spyOn(navigator, "onLine", "get").mockReturnValue(online);
		window.dispatchEvent(new Event(online ? "online" : "offline"));
	});

test("keeps the computer awake while something downloads", async () => {
	const app = await show();
	await waitFor(() => expect(app.awake()).toBe(true));
	await app.user.click(app.screen.getByRole("button", { name: "Pause all" }));
	await waitFor(() => expect(app.awake()).toBe(false));
	await app.user.click(app.screen.getByRole("button", { name: "Resume all" }));
	await waitFor(() => expect(app.awake()).toBe(true));
	await openSettings(app);
	await app.user.click(
		await app.screen.findByLabelText("Keep the computer awake"),
	);
	await waitFor(() => expect(app.awake()).toBe(false));
	expect(app.backend.preferences.get("keepAwake")).toBe(false);
});

test("waits for the network and goes on once it is back", async () => {
	const { screen, running } = await show();
	await network(false);
	await act(async () =>
		running[0].fail({ key: "errors.download.connection_lost", values: {} }),
	);
	expect(await screen.findByText(/There is no network/)).toBeTruthy();
	expect(screen.getAllByText("Waiting for the network")).toHaveLength(2);
	expect(running).toHaveLength(1);
	await network(true);
	await waitFor(() => expect(running).toHaveLength(2));
	expect(running[1].id).toBe(running[0].id);
	expect(screen.queryByText(/There is no network/)).toBeNull();
});

test("pauses the downloads during a game, when set to", async () => {
	const app = await show();
	await app.play("beta");
	expect(app.screen.queryByText(/while a game is running\.$/)).toBeNull();
	await openSettings(app);
	await pick(app, "While a game is running", "Pause downloads");
	await app.user.click(app.screen.getByRole("link", { name: /^Downloads/ }));
	expect(
		await app.screen.findByText("Downloads wait while a game is running."),
	).toBeTruthy();
	expect(app.running).toHaveLength(1);
	await app.play();
	await waitFor(() => expect(app.running).toHaveLength(2));
});

test("limits the downloads during a game, when set to", async () => {
	const app = await show({ whilePlaying: "limit", whilePlayingLimit: 3 });
	const limits = () => {
		const [last] = app.backend.callsOf("set_transfer_settings").slice(-1);
		return (last.settings as { limits: { http?: number } }).limits;
	};
	expect(limits().http).toBeUndefined();
	await app.play("beta");
	await waitFor(() => expect(limits().http).toBe(3 * 1024 * 1024));
	await app.play();
	await waitFor(() => expect(limits().http).toBeUndefined());
	expect(app.running).toHaveLength(1);
});

/** Picks what happens at the end, and has both downloads finish. */
const finishWith = async (option: string) => {
	const app = await show();
	await pick(app, "When everything is done", option);
	await act(async () => app.running[0].finish(null));
	await waitFor(() => expect(app.running).toHaveLength(2));
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await act(async () => app.running[1].finish(null));
	return app;
};
const pass = (seconds: number) =>
	act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

test("shuts the computer down a minute after the last download", async () => {
	const { screen, backend } = await finishWith("Shut down the computer");
	await pass(5);
	expect(screen.getByText(/The computer shuts down in \d+ s\./)).toBeTruthy();
	expect(backend.callsOf("restore_main")).toHaveLength(1);
	expect(backend.callsOf("keep_awake").at(-1)?.on).toBe(true);
	await pass(50);
	expect(backend.callsOf("power_off")).toHaveLength(0);
	await pass(12);
	expect(backend.callsOf("power_off")).toEqual([{ action: "shutdown" }]);
	await pass(120);
	expect(backend.callsOf("power_off")).toHaveLength(1);
});

test("stays on when the user cancels the countdown", async () => {
	const { screen, backend } = await finishWith("Put the computer to sleep");
	await pass(5);
	const dialog = screen.getByRole("dialog");
	const cancel = within(dialog).getByRole("button", { name: "Cancel" });
	await act(async () => cancel.click());
	await pass(120);
	expect(backend.callsOf("power_off")).toHaveLength(0);
	expect(screen.queryByRole("dialog")).toBeNull();
});

test("stays on when a game runs at the end", async () => {
	const { backend, play } = await finishWith("Shut down the computer");
	await pass(5);
	await play("beta");
	await pass(120);
	await play();
	await pass(120);
	expect(backend.callsOf("power_off")).toHaveLength(0);
});

test("stays on when a download failed", async () => {
	const app = await show();
	await pick(app, "When everything is done", "Shut down the computer");
	await act(async () =>
		app.running[0].fail({ key: "errors.download.write_failed", values: {} }),
	);
	await waitFor(() => expect(app.running).toHaveLength(2));
	vi.useFakeTimers({ shouldAdvanceTime: true });
	await act(async () => app.running[1].finish(null));
	await pass(120);
	expect(app.backend.callsOf("power_off")).toHaveLength(0);
});
