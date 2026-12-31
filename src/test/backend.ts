import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { BaseDirectory } from "@tauri-apps/api/path";
import type { Command } from "#lib/core/commands.js";

/*
 * A stand-in for the Rust side, for tests that show whole pages: files are
 * kept in memory, the plugins the page needs answer as on Windows, and a
 * test says what the launcher's own commands return.
 */

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

const HOME = "C:\\Users\\player";
const FOLDERS: Partial<Record<BaseDirectory, string>> = {
	[BaseDirectory.Home]: HOME,
	[BaseDirectory.Desktop]: `${HOME}\\Desktop`,
	[BaseDirectory.Temp]: "C:\\Temp",
	[BaseDirectory.Resource]: "C:\\App",
	[BaseDirectory.AppConfig]: "C:\\Config",
	[BaseDirectory.AppData]: "C:\\Config",
	[BaseDirectory.AppLocalData]: "C:\\Data",
	[BaseDirectory.AppCache]: "C:\\Data\\Cache",
	[BaseDirectory.AppLog]: "C:\\Data\\Logs",
};

const normalize = (path: string): string => {
	const out: string[] = [];
	for (const part of path.replace(/^\\\\\?\\/, "").split(/[\\/]+/)) {
		if (part === "..") out.pop();
		else if (part !== "." && part !== "") out.push(part);
	}
	return out.join("\\");
};

/** Files by their full path, whatever the case it is asked in. */
class Files {
	private files = new Map<string, { path: string; text: string }>();
	private dirs = new Set<string>();

	write(path: string, text: string) {
		const full = normalize(path);
		this.files.set(full.toLowerCase(), { path: full, text });
	}
	read(path: string): string | undefined {
		return this.files.get(normalize(path).toLowerCase())?.text;
	}
	json<T = unknown>(path: string): T | undefined {
		const text = this.read(path);
		return text === undefined ? undefined : (JSON.parse(text) as T);
	}
	mkdir(path: string) {
		this.dirs.add(normalize(path).toLowerCase());
	}
	private under(path: string) {
		const prefix = `${normalize(path).toLowerCase()}\\`;
		return [...this.files.entries()].filter(([key]) => key.startsWith(prefix));
	}
	isDir(path: string): boolean {
		return (
			this.dirs.has(normalize(path).toLowerCase()) ||
			this.under(path).length > 0
		);
	}
	exists(path: string): boolean {
		return this.read(path) !== undefined || this.isDir(path);
	}
	remove(path: string) {
		for (const [key] of this.under(path)) this.files.delete(key);
		const own = normalize(path).toLowerCase();
		this.files.delete(own);
		for (const dir of [...this.dirs])
			if (dir === own || dir.startsWith(`${own}\\`)) this.dirs.delete(dir);
	}
	rename(from: string, to: string) {
		// As the system does
		if (!this.exists(from)) throw `failed to rename old path: ${from}`;
		const text = this.read(from);
		if (text !== undefined) this.write(to, text);
		for (const [, file] of this.under(from))
			this.write(
				`${normalize(to)}${file.path.slice(normalize(from).length)}`,
				file.text,
			);
		this.remove(from);
	}
	list(path: string) {
		const at = normalize(path).length + 1;
		const names = new Map<string, boolean>();
		for (const [, file] of this.under(path)) {
			const [name = "", ...rest] = file.path.slice(at).split("\\");
			names.set(name, rest.length > 0 || !!names.get(name));
		}
		const own = `${normalize(path).toLowerCase()}\\`;
		for (const dir of this.dirs)
			if (dir.startsWith(own)) {
				const name = dir.slice(own.length).split("\\")[0] ?? "";
				if (![...names.keys()].some((n) => n.toLowerCase() === name))
					names.set(name, true);
			}
		return [...names].map(([name, isDirectory]) => ({
			name,
			isDirectory,
			isFile: !isDirectory,
			isSymlink: false,
		}));
	}
}

interface BackendOptions {
	/** The system it runs on, Windows when not given; paths stay Windows'. */
	os?: "windows" | "linux";
	/** What the built-in registry's address answers with. */
	registry?: unknown;
	/** Saved settings, as in preferences.json. */
	preferences?: Record<string, unknown>;
	/** Files there are already, by full path; objects are saved as JSON. */
	files?: Record<string, unknown>;
	/** The launcher's own commands (lib/core/commands), and any plugin's. */
	commands?: Partial<Record<Command, Handler>> & Record<string, Handler>;
}

/** Puts the stand-in in place. Call it before importing any page. */
const mockBackend = (options: BackendOptions = {}) => {
	const files = new Files();
	for (const [path, content] of Object.entries(options.files ?? {}))
		files.write(
			path,
			typeof content === "string" ? content : JSON.stringify(content),
		);
	// Past the first start's questions, unless a test is about them
	const preferences = new Map<string, unknown>(
		Object.entries({ welcomed: true, ...options.preferences }),
	);
	const calls: { command: string; args: Args }[] = [];
	const commands: Record<string, Handler> = { ...options.commands };

	const at = (path: unknown, baseDir?: BaseDirectory): string => {
		const text = String(path);
		if (/^([a-z]:|\\\\)/i.test(text) || baseDir === undefined) return text;
		return `${FOLDERS[baseDir] ?? "C:"}\\${text}`;
	};
	const bytes = (text: string) => [...new TextEncoder().encode(text)];
	const opt = (args: Args) => (args.options ?? {}) as Args;
	const fileAt = (args: Args) =>
		at(args.path, opt(args).baseDir as BaseDirectory | undefined);
	const readable = (path: string) => {
		const text = files.read(path);
		if (text === undefined)
			throw `failed to open file at path: ${path} (os error 2)`;
		return text;
	};
	const info = (path: string) => {
		if (!files.exists(path)) throw `failed to get metadata: ${path}`;
		const text = files.read(path);
		return {
			isFile: text !== undefined,
			isDirectory: text === undefined,
			isSymlink: false,
			size: text?.length ?? 0,
			mtime: 0,
			atime: 0,
			birthtime: 0,
			readonly: false,
		};
	};

	// As the store tells the page of each change to it
	const tellChange = (key: string) => {
		emit("store://change", {
			path: "preferences.json",
			resourceId: 1,
			key,
			value: preferences.get(key),
			exists: preferences.has(key),
		});
	};

	const plugins: Record<string, Handler> = {
		"plugin:path|resolve_directory": (args) =>
			normalize(
				`${FOLDERS[args.directory as BaseDirectory] ?? "C:"}\\${args.path ?? ""}`,
			),
		"plugin:path|join": (args) =>
			normalize((args.paths as string[]).join("\\")),
		"plugin:path|resolve": (args) =>
			normalize((args.paths as string[]).join("\\")),
		"plugin:path|normalize": (args) => normalize(String(args.path)),
		"plugin:path|dirname": (args) =>
			normalize(String(args.path)).split("\\").slice(0, -1).join("\\"),
		"plugin:path|basename": (args) => {
			const name = normalize(String(args.path)).split("\\").pop() ?? "";
			return args.ext && name.endsWith(String(args.ext))
				? name.slice(0, -String(args.ext).length)
				: name;
		},
		"plugin:path|is_absolute": (args) =>
			/^([a-z]:[\\/]|\\\\)/i.test(String(args.path)),

		"plugin:fs|exists": (args) => files.exists(fileAt(args)),
		"plugin:fs|read_text_file": (args) => bytes(readable(fileAt(args))),
		"plugin:fs|read_file": (args) => bytes(readable(fileAt(args))),
		"plugin:fs|mkdir": (args) => files.mkdir(fileAt(args)),
		"plugin:fs|read_dir": (args) => {
			if (!files.isDir(fileAt(args))) throw `no folder ${fileAt(args)}`;
			return files.list(fileAt(args));
		},
		"plugin:fs|remove": (args) => {
			if (!files.exists(fileAt(args))) throw `no file ${fileAt(args)}`;
			files.remove(fileAt(args));
		},
		"plugin:fs|rename": (args) =>
			files.rename(
				at(args.oldPath, opt(args).oldPathBaseDir as BaseDirectory),
				at(args.newPath, opt(args).newPathBaseDir as BaseDirectory),
			),
		"plugin:fs|copy_file": (args) =>
			files.write(
				at(args.toPath, opt(args).toPathBaseDir as BaseDirectory),
				readable(at(args.fromPath, opt(args).fromPathBaseDir as BaseDirectory)),
			),
		"plugin:fs|stat": (args) => info(fileAt(args)),
		"plugin:fs|lstat": (args) => info(fileAt(args)),

		"plugin:store|load": () => 1,
		"plugin:store|get_store": () => 1,
		"plugin:store|get": (args) => [
			preferences.get(String(args.key)),
			preferences.has(String(args.key)),
		],
		"plugin:store|has": (args) => preferences.has(String(args.key)),
		"plugin:store|set": (args) => {
			preferences.set(String(args.key), args.value);
			tellChange(String(args.key));
		},
		"plugin:store|delete": (args) => {
			const had = preferences.delete(String(args.key));
			if (had) tellChange(String(args.key));
			return had;
		},
		"plugin:store|entries": () => [...preferences],
		"plugin:store|keys": () => [...preferences.keys()],
		"plugin:store|save": () => null,

		"plugin:app|version": () => "0.0.0",
		"plugin:app|name": () => "LaunchLeg",
		"plugin:os|locale": () => "en-US",
		"plugin:deep-link|get_current": () => null,

		// The launcher's commands whose answer the page always reads
		sync_assets: () => ({}),
		// Rust checks what is in the file too
		allow_registry_file: (args) => {
			const path = String(args.path).replace(/^"(.*)"$/, "$1");
			if (!/^[a-z]:/i.test(path) || !files.exists(path))
				throw { key: "errors.registry.no_file", params: { path } };
			return path;
		},
		session_place: () => null,
		steam_shortcuts_ready: () => false,
		activity_stats: () => ({
			network: { received: 0, sent: 0 },
			disk: null,
			drives: [],
		}),
		compat_status: () => ({ tools: [], errors: [] }),
		resolve_release: () => {
			throw { key: "errors.resolve_release.failed", values: {} };
		},
		disk_usage: () => ({
			installedMods: 0,
			keptMods: 0,
			saveBackups: 0,
			cache: 0,
			logs: 0,
		}),
		find_leftovers: () => [],
		folder_sizes: ({ dirs }) => (dirs as string[]).map(() => null),
		scoped_checksums: ({ downloads }) =>
			(downloads as { checksum?: unknown }[]).map((dl) => dl.checksum ?? null),
		undo_patches: () => ({ restored: 0, left: 0 }),
		read_config: (args) => (args.paths as unknown[]).map(() => null),
		remove_mod_files: () => ({ removed: 0, replaced: [], changed: [] }),
		...Object.fromEntries(
			[
				"take_start_link",
				"list_accounts",
				"list_seeding",
				"find_files",
				"match_files",
				"find_executables",
				"running_games",
				"list_save_backups",
				"guess_saves",
				"list_save_folder",
				"find_steam_games",
				"shortcut_places",
				"shared_mod_files",
				"list_local_mod",
				"stash_files",
				"list_logs",
			].map((command) => [command, () => []]),
		),
		"plugin:notification|is_permission_granted": () => false,
	};

	const writeText = (body: unknown, headers: Record<string, string>) => {
		const options = JSON.parse(headers.options ?? "null") as {
			baseDir?: BaseDirectory;
			append?: boolean;
		} | null;
		const path = at(
			decodeURIComponent(headers.path ?? ""),
			options?.baseDir ?? undefined,
		);
		const text = new TextDecoder().decode(body as Uint8Array);
		files.write(path, (options?.append ? (files.read(path) ?? "") : "") + text);
	};

	mockWindows("main");
	mockIPC(
		(command, payload) => {
			const args = (payload ?? {}) as Args;
			calls.push({ command, args });
			const handler = commands[command] ?? plugins[command];
			// A command without an answer returns nothing, like many do
			return handler ? handler(args) : null;
		},
		{ shouldMockEvents: true },
	);
	// Written files travel as the request's body, their path in its headers,
	// which mockIPC doesn't pass on
	const internals = (
		window as unknown as {
			__TAURI_INTERNALS__: {
				invoke: (
					command: string,
					args: unknown,
					options?: { headers?: Record<string, string> },
				) => Promise<unknown>;
				convertFileSrc: (path: string) => string;
			};
			__TAURI_OS_PLUGIN_INTERNALS__: Record<string, string>;
		}
	).__TAURI_INTERNALS__;
	const { invoke } = internals;
	internals.invoke = async (command, args, options) => {
		if (/^plugin:fs\|write_(text_)?file$/.test(command))
			return writeText(args, options?.headers ?? {});
		return invoke(command, args, options);
	};
	internals.convertFileSrc = (path) =>
		`http://asset.localhost/${encodeURIComponent(path)}`;
	Object.assign(window, {
		__TAURI_OS_PLUGIN_INTERNALS__: {
			platform: options.os ?? "windows",
			os_type: options.os ?? "windows",
			family: options.os === "linux" ? "unix" : "windows",
			arch: "x86_64",
			version: "10.0.26100",
			eol: "\r\n",
			exe_extension: "exe",
		},
	});
	// Browser functions happy-dom lacks
	Object.assign(navigator, { getGamepads: () => [] });
	Object.assign(window, { Notification: { permission: "denied" } });
	const toggle = (newState: "open" | "closed") =>
		function (this: HTMLElement) {
			const event = Object.assign(new Event("toggle"), { newState });
			this.dispatchEvent(event);
		};
	Object.assign(HTMLElement.prototype, {
		showPopover: toggle("open"),
		hidePopover: toggle("closed"),
	});
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = String(input instanceof Request ? input.url : input);
		return url.endsWith("registry.json") && options.registry
			? new Response(JSON.stringify(options.registry), {
					headers: { "content-type": "application/json" },
				})
			: new Response("", { status: 404 });
	}) as typeof fetch;

	return {
		files,
		preferences,
		calls,
		/** Answers a command from now on. */
		on: (command: Command | (string & {}), handler: Handler) => {
			commands[command] = handler;
		},
		/** The arguments of each call of a command so far. */
		callsOf: (command: Command | (string & {})) =>
			calls.filter((call) => call.command === command).map(({ args }) => args),
		emit,
		clear: clearMocks,
	};
};

type Backend = ReturnType<typeof mockBackend>;

export type { Backend, BackendOptions };
export { mockBackend };
