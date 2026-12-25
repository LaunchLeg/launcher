// @vitest-environment happy-dom
import { emit } from "@tauri-apps/api/event";
import { waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";

const DIR = "C:\\Games\\test.game\\main";
const ENTRY = "C:\\Config\\library\\test.game\\main.json";
const LAUNCH = "launchleg://apps/test.game/instances/main/launch";

const app = (id: string, name: string, more: object = {}) => ({
	id,
	name,
	assets: { logo: "/a.webp", card: "/a.webp", background: "/a.webp" },
	launch: { executable: "Game.exe" },
	instances: [{ version: "main", name: "Main", tasks: [] }],
	...more,
});

const SCRIPT = { type: "patch", kind: "script", shell: "cmd", run: "echo hi" };

const registry = (more: object = {}) => ({
	id: "test",
	name: "Test registry",
	description: "For tests",
	apps: [app("test.game", "Test game", more), app("test.other", "Other game")],
});
const withScript = registry({
	patches: [{ id: "setup", when: "launch", tasks: [SCRIPT] }],
});

const entry = (appId: string, appName: string) => ({
	appId,
	instanceId: "main",
	appName,
	instanceName: "Main",
	os: "windows",
	installPath: `C:\\Games\\${appId}\\main`,
	status: "installed",
});

/** The launcher started by `link`, with the test game installed. */
const startedBy = (link: string, options: BackendOptions = {}) =>
	renderApp("/apps", {
		registry: registry(),
		...options,
		files: {
			[ENTRY]: entry("test.game", "Test game"),
			[`${DIR}\\Game.exe`]: "",
			...options.files,
		},
		commands: {
			take_start_link: () => [link],
			prepare_script: () => ({
				runnable: true,
				content: "echo hi",
				hash: "abc",
			}),
			run_script: () => 0,
			...options.commands,
		},
	});

const review = (screen: Awaited<ReturnType<typeof renderApp>>["screen"]) =>
	screen.findByRole("dialog", { name: "Run a script?" });

const errorsShown = ({
	callsOf,
}: Awaited<ReturnType<typeof startedBy>>["backend"]) =>
	callsOf("plugin:dialog|message").map(({ message }) => message);

test("runs a script once it is approved, and remembers it", async () => {
	const { screen, user, backend } = await startedBy(LAUNCH, {
		registry: withScript,
	});
	const dialog = await review(screen);
	expect(dialog.textContent).toContain("echo hi");
	expect(dialog.textContent).toContain("Test registry");
	expect(backend.callsOf("run_script")).toEqual([]);

	await user.click(within(dialog).getByRole("button", { name: "Run script" }));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("run_script")).toMatchObject([
		{ dir: DIR, hash: "abc" },
	]);
	expect(backend.files.json(ENTRY)).toMatchObject({ approvedScripts: ["abc"] });
});

test("doesn't ask about an approved script again", async () => {
	const { screen, backend } = await startedBy(LAUNCH, {
		registry: withScript,
		files: {
			[ENTRY]: {
				...entry("test.game", "Test game"),
				approvedScripts: ["abc"],
			},
		},
	});
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("run_script")).toHaveLength(1);
	expect(screen.queryByText("Run a script?")).toBeNull();
});

test("runs nothing when a script is declined", async () => {
	const { screen, user, backend } = await startedBy(LAUNCH, {
		registry: withScript,
	});
	const dialog = await review(screen);
	await user.click(within(dialog).getByRole("button", { name: "Don't run" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	// The game can be launched again, so this launch is over
	const launch = await screen.findByRole("button", { name: "Launch" });
	await waitFor(() => expect(launch).toHaveProperty("disabled", false));
	expect(backend.callsOf("run_script")).toEqual([]);
	expect(backend.callsOf("start_game")).toEqual([]);
	expect(backend.files.json(ENTRY)).not.toHaveProperty("approvedScripts");
});

test("keeps showing a script closed right after its approval", async () => {
	const { screen, user, backend } = await startedBy(LAUNCH, {
		registry: withScript,
		commands: { run_script: () => new Promise(() => {}) },
	});
	const dialog = await review(screen);
	// Remembering the approval takes a moment
	let save = () => {};
	const saving = new Promise<void>((resolve) => {
		save = resolve;
	});
	backend.on("plugin:fs|rename", async ({ oldPath, newPath }) => {
		await saving;
		backend.files.rename(String(oldPath), String(newPath));
	});
	await user.click(within(dialog).getByRole("button", { name: "Run script" }));
	(dialog as HTMLDialogElement).close();
	save();
	await waitFor(() => expect(backend.callsOf("run_script")).toHaveLength(1));
	const running = await screen.findByRole("dialog");
	expect(within(running).getByRole("button", { name: "Stop" })).toBeTruthy();
});

const withProgram = (task: object = {}) =>
	registry({
		patches: [
			{
				id: "setup",
				when: "launch",
				tasks: [{ type: "patch", kind: "program", ...task }],
			},
		],
	});
const program = (path: string, likely = false) => ({
	path,
	size: 2048,
	content: null,
	stamp: `stamp of ${path}`,
	likely,
});

test("asks about a program every time, and waits for it to close", async () => {
	let close = (_code: number) => {};
	const { screen, user, backend } = await startedBy(LAUNCH, {
		registry: withProgram({ file: "setup.exe", args: ["/D={installDir}"] }),
		commands: {
			find_programs: () => ({
				runnable: true,
				programs: [program("setup.exe", true)],
			}),
			run_program: () =>
				new Promise((resolve) => {
					close = resolve;
				}),
		},
	});
	const dialog = await screen.findByRole("dialog", { name: "Run a program?" });
	expect(dialog.textContent).toContain("setup.exe");
	expect(dialog.textContent).toContain(`/D=${DIR}`);
	expect(dialog.textContent).toContain("Test registry");
	expect(backend.callsOf("run_program")).toEqual([]);

	await user.click(within(dialog).getByRole("button", { name: "Run program" }));
	await waitFor(() => expect(backend.callsOf("run_program")).toHaveLength(1));
	expect(backend.callsOf("run_program")).toMatchObject([
		{
			dir: DIR,
			file: "setup.exe",
			args: [`/D=${DIR}`],
			stamp: "stamp of setup.exe",
		},
	]);
	expect(
		within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }),
	).toBeTruthy();
	expect(backend.callsOf("start_game")).toEqual([]);

	close(0);
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(screen.queryByRole("dialog")).toBeNull();
	expect(backend.files.json(ENTRY)).not.toHaveProperty("approvedScripts");
});

test("has the user pick a program it isn't sure about", async () => {
	const { screen, user, backend } = await startedBy(LAUNCH, {
		registry: withProgram(),
		commands: {
			find_programs: () => ({
				runnable: true,
				programs: [program("a8f3.exe"), program("b1.exe")],
			}),
			run_program: () => 0,
		},
	});
	const dialog = await screen.findByRole("dialog", { name: "Run a program?" });
	const runButton = within(dialog).getByRole("button", { name: "Run program" });
	expect(runButton).toHaveProperty("disabled", true);
	await user.click(within(dialog).getByText("b1.exe"));
	await user.click(runButton);
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("run_program")).toMatchObject([{ file: "b1.exe" }]);
});

test("stops when a program fails", async () => {
	const { backend } = await (async () => {
		const started = await startedBy(LAUNCH, {
			registry: withProgram({ file: "setup.exe" }),
			commands: {
				find_programs: () => ({
					runnable: true,
					programs: [program("setup.exe", true)],
				}),
				run_program: () => 5,
			},
		});
		const { screen, user } = started;
		await user.click(
			await screen.findByRole("button", { name: "Run program" }),
		);
		return started;
	})();
	await waitFor(() => expect(errorsShown(backend)).toHaveLength(1));
	expect(errorsShown(backend)[0]).toContain("setup.exe");
	expect(backend.callsOf("start_game")).toEqual([]);
});

test("asks before a link passes its own parameters to the game", async () => {
	const { screen, backend } = await startedBy(`${LAUNCH}?args=-dev%20+map`);
	const dialog = await screen.findByRole("dialog");
	expect(dialog.textContent).toContain("-dev+map");
	expect(backend.callsOf("start_game")).toEqual([]);
});

test("starts nothing for a link to a game that isn't installed", async () => {
	const { backend } = await startedBy(
		"launchleg://apps/test.other/instances/main/launch",
	);
	await waitFor(() => expect(errorsShown(backend)).toHaveLength(1));
	expect(window.location.pathname).toBe("/apps/test.other/instances/main");
	expect(backend.callsOf("start_game")).toEqual([]);
});

test("handles every link of many that arrive in a row", async () => {
	const { backend } = await startedBy("launchleg://apps/missing");
	await waitFor(() => expect(errorsShown(backend)).toHaveLength(1));
	for (let i = 0; i < 40; i++) {
		await emit("deep-link://new-url", [`launchleg://apps/missing.${i}`]);
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	await waitFor(() => expect(errorsShown(backend)).toHaveLength(41));
	expect(errorsShown(backend)[40]).toContain("missing.39");
});

test("loads the library around a file it can't read", async () => {
	const logged = vi.spyOn(console, "error").mockImplementation(() => {});
	const broken = "C:\\Config\\library\\test.other\\main.json";
	const { screen, backend } = await renderApp("/library", {
		registry: registry(),
		files: {
			[ENTRY]: entry("test.game", "Test game"),
			[broken]: "{ not json",
		},
	});
	await screen.findAllByText("Test game");
	expect(screen.queryByText("Other game")).toBeNull();
	// Kept under another name, so nothing writes over it
	expect(backend.files.read(broken)).toBeUndefined();
	const [backup] = backend.files.list("C:\\Config\\library\\test.other");
	expect(backup.name).toMatch(/^main\.json\..*\.bak$/);
	expect(logged).toHaveBeenCalled();
	logged.mockRestore();
});
