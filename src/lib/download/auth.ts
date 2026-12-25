import type { Channel } from "@tauri-apps/api/core";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import type { AccountData, AuthState } from "#schema/auth.js";
import type { DownloadConfig } from "#schema/registry.js";

/*
 * Signing in to Steam is optional: only a Steam download the registry does
 * not mark `public` needs an account, and the sign-in comes up right when
 * one is about to start (see components/providers/auth).
 */

const SESSION_EXPIRED_KEY = "errors.auth.session_expired";
const SIGN_IN_CANCELLED_KEY = "errors.auth.sign_in_cancelled";

/**
 * Runs `run` with the signed-in account when `needed`, asking the user to
 * sign in first if nobody is; without `needed`, with no account. A closed
 * sign-in rejects with signInCancelledError.
 */
type WithAccount = <T>(
	needed: boolean,
	run: (account?: string) => Promise<T>,
) => Promise<T>;

/** Whether a download needs a signed-in Steam account. */
const needsAccount = (download: DownloadConfig): boolean =>
	download.source === "steam" && !download.anonymous;

// What waiting for a sign-in rejects with when the user closes it. Treated
// like a cancelled download: never shown, the user chose it.
const signInCancelledError = () =>
	new LauncherError(SIGN_IN_CANCELLED_KEY, "The Steam sign-in was closed.");

const isSignInCancelled = (err: unknown): boolean =>
	err instanceof LauncherError && err.key === SIGN_IN_CANCELLED_KEY;

const isSessionExpired = (err: unknown): boolean =>
	err instanceof LauncherError && err.key === SESSION_EXPIRED_KEY;

/** Forgets the launcher's saved session for an account. */
const forgetSession = async (account: string) =>
	await invokeCommand("sign_out", { account });

/** Where the launcher keeps an account's session; none when it has none. */
interface SessionPlace {
	/** The system's keychain, or the launcher's own file when there is none */
	place: "keychain" | "file";
	/** The file */
	path: string;
}

const getSessionPlace = async (account: string): Promise<SessionPlace | null> =>
	await invokeCommand<SessionPlace | null>("session_place", { account });

const listAccounts = async (): Promise<AccountData[]> =>
	await invokeCommand<AccountData[]>("list_accounts");

const setupQr = async (authChannel: Channel<AuthState>) =>
	await invokeCommand("login_qr", {
		channel: authChannel,
	});

const loginCred = async (
	username: string,
	password: string,
	authChannel: Channel<AuthState>,
) =>
	await invokeCommand("login_creds", {
		account: {
			username,
			password,
		},
		channel: authChannel,
	});

const sendCode = async (code: string) =>
	await invokeCommand("submit_guard_code", {
		code: {
			event: "steamGuardCode",
			data: {
				code: code,
			},
		},
	});

const grabAuth = async (accountName: string, authChannel: Channel<AuthState>) =>
	await invokeCommand("login_auto", {
		account: accountName,
		channel: authChannel,
	});

export type { SessionPlace, WithAccount };
export {
	forgetSession,
	getSessionPlace,
	grabAuth,
	isSessionExpired,
	isSignInCancelled,
	listAccounts,
	loginCred,
	needsAccount,
	sendCode,
	setupQr,
	signInCancelledError,
};
