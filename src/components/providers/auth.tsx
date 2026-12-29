import {
	RiArrowLeftLine,
	RiComputerLine,
	RiKeyLine,
	RiQrCodeLine,
} from "@remixicon/react";
import { Channel } from "@tauri-apps/api/core";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import QRCode from "react-qr-code";
import { useTranslations } from "use-intl";
import { GuideButton, useGuides } from "#components/providers/guide.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import Spinner from "#components/ui/spinner.js";
import { LauncherError, toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	forgetSession,
	grabAuth,
	isSessionExpired,
	listAccounts,
	loginCred,
	sendCode,
	setupQr,
	signInCancelledError,
	type WithAccount,
} from "#lib/download/auth.js";
import { getAccount, saveAccount } from "#lib/settings/preferences.js";
import type { AccountData, AuthState } from "#schema/auth.js";

/*
 * Steam sign-in, only when something needs it. Nothing in the launcher asks
 * for an account up front: a Steam download that is not public calls
 * `withAccount` (or `requireAccount`) right before it starts, and that opens
 * the sign-in over whatever is on screen, the first time after a guide to it.
 * Closing either rejects with signInCancelledError, which callers treat like a
 * cancel.
 */

interface AuthManager {
	// The signed-in account name; undefined when nobody is (or still loading)
	account: string | undefined;
	ready: boolean;
	/** The signed-in account, after asking the user to sign in if nobody is. */
	requireAccount: () => Promise<string>;
	/** Opens the sign-in on its own, as from the settings. */
	signIn: () => Promise<string>;
	/** Signs out and forgets the launcher's saved session for the account. */
	signOut: () => Promise<void>;
	withAccount: WithAccount;
}

const DIALOG_ID = "steam-sign-in";

// Why the sign-in came up
type Reason = "required" | "expired" | "manual";
type View = "choose" | "credentials" | "code" | "qr" | "auto";

interface Pending {
	promise: Promise<string>;
	resolve: (account: string) => void;
	reject: (error: LauncherError) => void;
}

const AuthContext = createContext<AuthManager | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { showGuide } = useGuides();

	const [account, setAccount] = useState<string | undefined>(undefined);
	const [ready, setReady] = useState(false);
	useEffect(() => {
		getAccount()
			.then(setAccount)
			.catch(() => setAccount(undefined))
			.finally(() => setReady(true));
	}, []);

	const [reason, setReason] = useState<Reason>("required");
	const [view, setView] = useState<View>("choose");
	const [busy, setBusy] = useState(false);
	const [challengeUrl, setChallengeUrl] = useState("");
	const [localAccounts, setLocalAccounts] = useState<AccountData[]>([]);
	// One sign-in at a time; everything that needs it waits on the same one
	const pending = useRef<Pending | null>(null);
	// The login flow in progress. Detached when the sign-in closes, so a late
	// approval (the QR flow keeps waiting in the backend) signs nobody in.
	const loginEvents = useRef<Channel<AuthState> | null>(null);

	const detachLogin = () => {
		if (loginEvents.current) loginEvents.current.onmessage = () => {};
		loginEvents.current = null;
	};

	const open = useCallback(
		(why: Reason): Promise<string> => {
			if (!pending.current) {
				let resolve: Pending["resolve"] = () => {};
				let reject: Pending["reject"] = () => {};
				const promise = new Promise<string>((done, fail) => {
					resolve = done;
					reject = fail;
				});
				pending.current = { promise, resolve, reject };
				setReason(why);
				setView("choose");
				// Someone whose session expired has signed in before
				const explained =
					why === "expired" ? Promise.resolve() : showGuide("steam", () => {});
				explained.then(
					() => openDialog(DIALOG_ID),
					() => {
						pending.current = null;
						reject(signInCancelledError());
					},
				);
			}
			return pending.current.promise;
		},
		[showGuide],
	);

	// The dialog closed: by the user (the wait rejects) or after signing in
	// (the wait was settled before closing)
	const onClose = () => {
		detachLogin();
		setBusy(false);
		setChallengeUrl("");
		setLocalAccounts([]);
		const waiting = pending.current;
		pending.current = null;
		waiting?.reject(signInCancelledError());
	};

	const approved = async (name: string) => {
		detachLogin();
		await saveAccount(name);
		setAccount(name);
		const waiting = pending.current;
		pending.current = null;
		waiting?.resolve(name);
		closeDialog(DIALOG_ID);
	};

	const loginChannel = () => {
		detachLogin();
		const channel = new Channel<AuthState>();
		channel.onmessage = async (message) => {
			switch (message.event) {
				case "guardScan":
					setChallengeUrl(message.data.challengeUrl);
					break;
				case "needsCode":
					setBusy(false);
					setView("code");
					break;
				case "approved":
					await approved(message.data.accountName).catch(showError);
					break;
				case "expired":
					setChallengeUrl("expired");
					break;
				case "error":
					// The login flow is over: back to where a new one starts.
					// The credentials and account list stay to try again.
					setBusy(false);
					setChallengeUrl("");
					setView((current) =>
						current === "code"
							? "credentials"
							: current === "qr"
								? "choose"
								: current,
					);
					await showError(
						toLauncherError(message.data.error, "errors.auth.login_failed"),
					);
					break;
			}
		};
		loginEvents.current = channel;
		return channel;
	};

	const requireAccount = useCallback(async () => {
		// Read from the store, not the state: it may still be loading
		const stored = await getAccount();
		return stored ?? open("required");
	}, [open]);

	const signIn = useCallback(() => open("manual"), [open]);

	// Signs out here even when the session couldn't be removed; returns why
	const forget = useCallback(async (name: string): Promise<unknown> => {
		let failure: unknown;
		await forgetSession(name).catch((err) => {
			console.warn("Forgetting the Steam session failed:", err);
			failure = err;
		});
		await saveAccount("");
		setAccount(undefined);
		return failure;
	}, []);

	const signOut = useCallback(async () => {
		const stored = await getAccount();
		if (!stored) return;
		// The user asked for it to be gone: say so if it isn't
		const failure = await forget(stored);
		if (failure) throw failure;
	}, [forget]);

	const withAccount = useCallback<WithAccount>(
		async (needed, run) => {
			if (!needed) return run(undefined);
			const signedIn = await requireAccount();
			try {
				return await run(signedIn);
			} catch (err) {
				if (!isSessionExpired(err)) throw err;
				// Steam turned the saved session down: sign in again, once
				await forget(signedIn);
				return run(await open("expired"));
			}
		},
		[requireAccount, forget, open],
	);

	const description =
		reason === "expired"
			? t("auth.reason.expired")
			: reason === "manual"
				? t("auth.reason.manual")
				: t("auth.reason.required");

	const back = (
		<Button
			size="sm"
			className="self-start"
			disabled={busy}
			onClick={() => {
				detachLogin();
				setChallengeUrl("");
				setView("choose");
			}}
		>
			<RiArrowLeftLine />
			{t("common.back")}
		</Button>
	);

	return (
		<AuthContext
			value={{ account, ready, requireAccount, signIn, signOut, withAccount }}
		>
			{children}
			<Dialog
				id={DIALOG_ID}
				width="md"
				title={t("auth.header")}
				description={view === "choose" ? description : undefined}
				onClose={onClose}
			>
				{view === "choose" && (
					<div className="flex flex-col gap-2">
						<Button
							className="justify-start"
							onClick={() => setView("credentials")}
						>
							<RiKeyLine />
							{t("auth.credentials.button")}
						</Button>
						<Button
							className="justify-start"
							onClick={async () => {
								setChallengeUrl("");
								setView("qr");
								await setupQr(loginChannel()).catch(showError);
							}}
						>
							<RiQrCodeLine />
							{t("auth.qr_code.button")}
						</Button>
						<Button
							className="justify-start"
							onClick={async () => {
								try {
									setLocalAccounts(await listAccounts());
									setView("auto");
								} catch (err) {
									await showError(err);
								}
							}}
						>
							<RiComputerLine />
							{t("auth.auto.button")}
						</Button>
						<span className="pt-1 text-[12px] leading-4 text-fg-faint">
							{t("auth.privacy")}
						</span>
						<GuideButton guide="steam" className="self-start" />
					</div>
				)}

				{view === "credentials" && (
					<form
						className="flex flex-col gap-3"
						onSubmit={async (ev) => {
							ev.preventDefault();
							const form = new FormData(ev.currentTarget);
							const username = form.get("username")?.toString();
							const password = form.get("password")?.toString();
							if (!username || !password) {
								await showError("errors.auth.required_credentials");
								return;
							}
							setBusy(true);
							await loginCred(username, password, loginChannel()).catch(
								async (err) => {
									setBusy(false);
									await showError(err);
								},
							);
						}}
					>
						{back}
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="steam-username"
								className="text-[13px] text-fg-muted"
							>
								{t("auth.credentials.username.label")}
							</label>
							<TextInput
								id="steam-username"
								name="username"
								type="text"
								autoComplete="username"
								placeholder={t("auth.credentials.username.placeholder")}
								required
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="steam-password"
								className="text-[13px] text-fg-muted"
							>
								{t("auth.credentials.password.label")}
							</label>
							<TextInput
								id="steam-password"
								name="password"
								type="password"
								autoComplete="current-password"
								placeholder={t("auth.credentials.password.placeholder")}
								required
							/>
						</div>
						<Button
							variant="primary"
							type="submit"
							className="self-end"
							disabled={busy}
						>
							{busy && (
								<Spinner className="size-4 fill-on-accent text-on-accent/20" />
							)}
							{t("auth.credentials.submit")}
						</Button>
					</form>
				)}

				{view === "code" && (
					<form
						className="flex flex-col gap-3"
						onSubmit={async (ev) => {
							ev.preventDefault();
							const token = new FormData(ev.currentTarget).get("token");
							if (!token) {
								await showError("errors.auth.required_token");
								return;
							}
							await sendCode(token.toString()).catch(showError);
						}}
					>
						{back}
						<div className="flex flex-col">
							<span className="text-sm text-fg">
								{t("auth.mfa.mobile.title")}
							</span>
							<span className="text-[13px] text-fg-subtle">
								{t("auth.mfa.mobile.details")}
							</span>
						</div>
						<div className="flex flex-col gap-1.5">
							<label
								htmlFor="steam-token"
								className="text-[13px] text-fg-muted"
							>
								{t("auth.mfa.token.label")}
							</label>
							<TextInput
								id="steam-token"
								name="token"
								type="text"
								autoComplete="one-time-code"
								placeholder={t("auth.mfa.token.placeholder")}
								required
							/>
						</div>
						<Button variant="primary" type="submit" className="self-end">
							{t("auth.mfa.token.submit")}
						</Button>
					</form>
				)}

				{view === "qr" && (
					<div className="flex flex-col gap-3">
						{back}
						<div className="flex flex-col items-center gap-3">
							{!challengeUrl ? (
								<div className="flex flex-row items-center gap-2 text-[13px] text-fg-subtle">
									<Spinner className="size-4 fill-spinner text-spinner-track" />
									{t("auth.qr_code.loading")}
								</div>
							) : challengeUrl === "expired" ? (
								<span className="text-[13px] text-fg-subtle">
									{t("auth.qr_code.expired")}
								</span>
							) : (
								<>
									<div className="w-fit rounded-inset bg-qr p-2">
										<QRCode value={challengeUrl} size={192} />
									</div>
									<a
										className="text-[13px] text-accent-300 hover:text-accent-200 hover:underline"
										href="https://help.steampowered.com/faqs/view/7EFD-3CAE-64D3-1C31#qrlogin"
										target="_blank"
										rel="noopener"
									>
										{t("auth.qr_code.tutorial")}
									</a>
								</>
							)}
						</div>
					</div>
				)}

				{view === "auto" && (
					<div className="flex flex-col gap-2">
						{back}
						<span className="text-[13px] text-fg-subtle">
							{t("auth.auto.description")}
						</span>
						{localAccounts.length ? (
							localAccounts.map((local) => (
								<Button
									key={local.steamId}
									className="justify-start"
									disabled={busy}
									onClick={async () => {
										setBusy(true);
										await grabAuth(local.accountName, loginChannel()).catch(
											showError,
										);
										setBusy(false);
									}}
								>
									<span className="truncate">{local.personaName}</span>
									<span className="truncate text-fg-subtle">
										{local.accountName}
									</span>
								</Button>
							))
						) : (
							<span className="text-[13px] text-fg-faint">
								{t("auth.auto.none")}
							</span>
						)}
					</div>
				)}
			</Dialog>
		</AuthContext>
	);
};

export const useAuth = (): AuthManager => {
	const context = useContext(AuthContext);
	if (!context)
		throw new LauncherError(
			"errors.auth.manager_not_found",
			"useAuth must be used within AuthProvider",
		);
	return context;
};
