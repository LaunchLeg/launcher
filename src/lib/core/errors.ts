import { invoke } from "@tauri-apps/api/core";
import type { Command } from "#lib/core/commands.js";

/**
 * Unified error class for the launcher.
 * Every error in the application is represented as a LauncherError,
 * containing a structured i18n translation key (`key`), optional parameters (`params`),
 * and a human-readable fallback message (`message`).
 * `fallback` marks a key that was picked for an error that had none of its
 * own; a caller that knows better (`toLauncherError`'s `defaultKey`) wins.
 */
export class LauncherError extends Error {
	public readonly key: string;
	public readonly params?: Record<string, unknown>;
	public readonly fallback: boolean;

	constructor(
		key: string,
		message?: string,
		params?: Record<string, unknown>,
		{ fallback = false }: { fallback?: boolean } = {},
	) {
		super(message || key);
		this.name = "LauncherError";
		this.key = key;
		this.params = params;
		this.fallback = fallback;

		Object.setPrototypeOf(this, new.target.prototype);

		const ErrorCtor = Error as typeof Error & {
			// biome-ignore lint/complexity/noBannedTypes: This is an intended behavior
			captureStackTrace?: (target: object, ctor?: Function) => void;
		};
		if (ErrorCtor.captureStackTrace) {
			ErrorCtor.captureStackTrace(this, LauncherError);
		}
	}
}

/**
 * Normalizes any error (string translation key, standard JS Error, primitive, IPC error object, or LauncherError)
 * into a guaranteed `LauncherError` instance. An error without a key of its own
 * gets `defaultKey`, also one that only had a fallback key so far.
 */
export function toLauncherError(
	err: unknown,
	defaultKey?: string,
): LauncherError {
	const withDefault = (message?: string, params?: Record<string, unknown>) =>
		new LauncherError(defaultKey ?? "errors.unknown", message, params, {
			fallback: true,
		});

	if (err instanceof LauncherError) {
		return err.fallback && defaultKey && err.key !== defaultKey
			? withDefault(err.message, err.params)
			: err;
	}

	if (typeof err === "string") {
		const trimmed = err.trim();
		if (trimmed.startsWith("errors.")) {
			return new LauncherError(trimmed);
		}
		return withDefault(trimmed);
	}

	if (err instanceof Error) {
		const msg = err.message ? err.message.trim() : "";
		if (msg.startsWith("errors.")) {
			return new LauncherError(msg);
		}
		return withDefault(msg || err.name);
	}

	if (typeof err === "object" && err !== null) {
		const obj = err as Record<string, unknown>;

		if (typeof obj.key === "string" && obj.key.trim().startsWith("errors.")) {
			const params =
				typeof obj.params === "object" && obj.params !== null
					? (obj.params as Record<string, unknown>)
					: undefined;
			return new LauncherError(
				obj.key.trim(),
				typeof obj.message === "string" ? obj.message : undefined,
				params,
			);
		}

		if (typeof obj.error === "string") {
			const errorStr = obj.error.trim();
			if (errorStr.startsWith("errors.")) {
				return new LauncherError(errorStr);
			}
			return withDefault(errorStr);
		}

		if (typeof obj.message === "string") {
			const msg = obj.message.trim();
			if (msg.startsWith("errors.")) {
				return new LauncherError(msg);
			}
			return withDefault(msg);
		}
	}

	return withDefault(String(err));
}

/**
 * Wraps Tauri's `invoke` function, ensuring any rejected error is transformed into a `LauncherError`.
 * An error without a key gets `errors.<cmd>.failed` as a fallback, which the
 * caller's own `defaultKey` replaces.
 */
export async function invokeCommand<T>(
	cmd: Command,
	args?: Record<string, unknown>,
): Promise<T> {
	try {
		return await invoke<T>(cmd, args);
	} catch (err) {
		throw toLauncherError(err, `errors.${cmd}.failed`);
	}
}
