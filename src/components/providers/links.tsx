import { RiAddLine } from "@remixicon/react";
import { onOpenUrl } from "@tauri-apps/plugin-deep-link";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { useCloud } from "#components/providers/cloud.js";
import { useRegistry } from "#components/providers/registry.js";
import RegistryCount from "#components/settings/registryCount.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import Spinner from "#components/ui/spinner.js";
import BRAND from "#lib/core/brand.js";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { fetchRegistry } from "#lib/data/registry.js";
import { findApp, findVersion } from "#lib/library/renamed.js";
import {
	type DeepLink,
	gameLink,
	type LinkedGame,
	parseDeepLink,
	routeFor,
} from "#lib/system/links.js";
import { registryApps } from "#lib/tools/core.js";
import type { RegistryDetails } from "#schema/registry.js";

// A launch a link asked for, waiting for the instance page to pick it up
interface LaunchRequest {
	appId: string;
	instanceId: string;
	args: string[];
	at: number;
	// Asked for inside the launcher (a Launch button on the Library page),
	// not by a link
	inApp?: boolean;
}

// A request the page never picked up (the user had to sign in first, say)
// does not start the game later
const LAUNCH_REQUEST_TTL_MS = 60_000;

interface LaunchTargetId {
	appId: string;
	instanceId: string;
}

interface DeepLinks {
	// Changes whenever a new launch request arrives
	launchRequest: LaunchRequest | undefined;
	/**
	 * The waiting launch for this instance, once: it is cleared as it is taken,
	 * so nothing can start the game twice from one link.
	 */
	takeLaunchRequest: (
		appId: string,
		instanceId: string,
	) => LaunchRequest | undefined;
	/**
	 * Launches an instance with its page's checks, updates and patches, but
	 * leaves the player where they are (see BackgroundLaunches). On its own
	 * page, the page does it.
	 */
	requestLaunch: (appId: string, instanceId: string) => void;
	/** The same from its page, which opens: for what has to be asked there. */
	launchOnPage: (appId: string, instanceId: string) => void;
	// The launches under way without their page
	launches: readonly LaunchTargetId[];
	endLaunch: (appId: string, instanceId: string) => void;
	/** Whether the instance, or any of the app's, is one of them. */
	isLaunching: (appId: string, instanceId?: string) => boolean;
}

const DeepLinkContext = createContext<DeepLinks | undefined>(undefined);

const REGISTRY_DIALOG = "registry-link-dialog";

type FetchState = "fetching" | "ready" | "error";

/**
 * Receives the launcher's `<scheme>://` links, from a cold start and while running, and acts
 * on them once the registries are loaded (a link names apps from them).
 * Pages and settings are opened directly; adding a registry (also the one of
 * a shared game that none here offers) and starting a game with extra
 * parameters ask first.
 */
export const DeepLinkProvider = ({ children }: { children: ReactNode }) => {
	const t = useTranslations();
	const { errorText, showError } = useErrors();
	const { apps, registries, loading, add } = useRegistry();
	const cloud = useCloud();

	// Links that arrived before the registries were ready
	const [incoming, setIncoming] = useState<string[]>([]);
	const receive = useCallback((urls: string[] | null) => {
		if (urls?.length) setIncoming((prev) => [...prev, ...urls]);
	}, []);

	// The link that started the launcher. The backend hands it out once per
	// run, so reloading the page does not act on it again; the ref covers
	// StrictMode mounting twice.
	const readStartLink = useRef(false);
	useEffect(() => {
		if (!readStartLink.current) {
			readStartLink.current = true;
			invokeCommand<string[]>("take_start_link")
				.then(receive)
				.catch((err) => console.warn("Reading the start link failed:", err));
		}
		const unlisten = onOpenUrl(receive);
		return () => {
			unlisten.then((stop) => stop()).catch(() => {});
		};
	}, [receive]);

	const launchRef = useRef<LaunchRequest | undefined>(undefined);
	const [launchRequest, setLaunchRequest] = useState<LaunchRequest>();
	const takeLaunchRequest = useCallback<DeepLinks["takeLaunchRequest"]>(
		(appId, instanceId) => {
			const request = launchRef.current;
			if (!request) return undefined;
			if (Date.now() - request.at > LAUNCH_REQUEST_TTL_MS) {
				launchRef.current = undefined;
				return undefined;
			}
			if (request.appId !== appId || request.instanceId !== instanceId)
				return undefined;
			launchRef.current = undefined;
			return request;
		},
		[],
	);

	const launchOnPage = useCallback<DeepLinks["launchOnPage"]>(
		(appId, instanceId) => {
			const request = {
				appId,
				instanceId,
				args: [],
				at: Date.now(),
				inApp: true,
			};
			launchRef.current = request;
			setLaunchRequest(request);
			navigate(routeFor({ kind: "instance", appId, instanceId }) ?? "/");
		},
		[],
	);

	const [launches, setLaunches] = useState<readonly LaunchTargetId[]>([]);
	const requestLaunch = useCallback<DeepLinks["requestLaunch"]>(
		(appId, instanceId) => {
			const page = routeFor({ kind: "instance", appId, instanceId });
			if (window.location.pathname === page) launchOnPage(appId, instanceId);
			else
				setLaunches((now) =>
					now.some((l) => l.appId === appId && l.instanceId === instanceId)
						? now
						: [...now, { appId, instanceId }],
				);
		},
		[launchOnPage],
	);
	const endLaunch = useCallback<DeepLinks["endLaunch"]>(
		(appId, instanceId) =>
			setLaunches((now) =>
				now.filter((l) => l.appId !== appId || l.instanceId !== instanceId),
			),
		[],
	);
	const isLaunching = useCallback<DeepLinks["isLaunching"]>(
		(appId, instanceId) =>
			launches.some(
				(l) =>
					l.appId === appId &&
					(instanceId === undefined || l.instanceId === instanceId),
			),
		[launches],
	);

	// Adding a registry from a link
	const [registryUrl, setRegistryUrl] = useState<string>();
	// The game the link is to, when it only offers the registry for it
	const [linked, setLinked] = useState<LinkedGame>();
	const [fetchState, setFetchState] = useState<FetchState>("fetching");
	const [fetchError, setFetchError] = useState("");
	const [preview, setPreview] = useState<RegistryDetails | null>(null);
	const [saving, setSaving] = useState(false);
	const fetchRun = useRef(0);

	const promptRegistry = async (url: string, game?: LinkedGame) => {
		const run = ++fetchRun.current;
		setRegistryUrl(url);
		setLinked(game);
		setPreview(null);
		setFetchState("fetching");
		openDialog(REGISTRY_DIALOG);
		try {
			const data = await fetchRegistry(url);
			if (run !== fetchRun.current) return;
			setPreview(data);
			setFetchState("ready");
		} catch (err) {
			if (run !== fetchRun.current) return;
			setFetchError(errorText(err));
			setFetchState("error");
		}
	};

	const notFound = (target: string) =>
		showError(
			new LauncherError("errors.deeplink.not_found", undefined, { target }),
		);

	// The link by the ids its game and version go by here: one made elsewhere,
	// or before its registry renamed them, may name others
	const local = (link: DeepLink): DeepLink => {
		const app = "appId" in link && findApp(apps, link.appId);
		if (!app) return link;
		if (!("instanceId" in link)) return { ...link, appId: app.id };
		const instance = findVersion(app, link.instanceId);
		return {
			...link,
			appId: app.id,
			instanceId: instance?.version ?? link.instanceId,
		};
	};

	// Whether what a link points at is offered by a registry
	const check = (link: DeepLink): boolean => {
		if (!("appId" in link)) return true;
		const app = apps.find((a) => a.id === link.appId);
		if (!app) {
			notFound(link.appId);
			return false;
		}
		if (link.kind === "app") return true;
		const target = `${app.name} ${link.instanceId}`;
		if (!app.instances.some((i) => i.version === link.instanceId)) {
			notFound(target);
			return false;
		}
		if (
			link.kind === "settings" &&
			link.modId &&
			!app.mods?.some((mod) => mod.id === link.modId)
		) {
			notFound(`${target}: ${link.modId}`);
			return false;
		}
		return true;
	};

	const handle = (raw: string) => {
		const parsed = parseDeepLink(raw);
		if (!parsed.ok) {
			console.warn("Refused a link:", parsed.problem, raw);
			showError(`errors.deeplink.${parsed.problem}`);
			return;
		}
		const link = local(parsed.link);
		if (
			(link.kind === "app" || link.kind === "instance") &&
			link.registry &&
			!apps.some((app) => app.id === link.appId)
		) {
			if (BRAND.customRegistries) promptRegistry(link.registry, link);
			else showError("errors.deeplink.registries_disabled");
			return;
		}
		if (!check(link)) return;
		if (link.kind === "addRegistry") {
			if (!BRAND.customRegistries) {
				showError("errors.deeplink.registries_disabled");
				return;
			}
			promptRegistry(link.url);
			return;
		}
		if (link.kind === "connectCloud")
			cloud.finish(link.code, link.state).catch((err) => showError(err));
		if (link.kind === "launch") {
			const request = { ...link, at: Date.now() };
			launchRef.current = request;
			setLaunchRequest(request);
		}
		const route = routeFor(link);
		if (route) navigate(route);
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once per batch of links, with the `handle` of the render that brought it, which has the loaded registries
	useEffect(() => {
		if (loading || !incoming.length) return;
		// One that arrives before this is applied stays for the next run
		setIncoming((current) => current.slice(incoming.length));
		for (const raw of incoming) handle(raw);
	}, [loading, incoming]);

	const sharedApp =
		linked && preview
			? findApp(registryApps(preview), linked.appId)
			: undefined;

	const handleAdd = async () => {
		if (!preview) return;
		setSaving(true);
		try {
			await add(preview);
			closeDialog(REGISTRY_DIALOG);
			// Opened as any link once the registry's games are listed
			if (linked && sharedApp) {
				const version =
					linked.instanceId === undefined
						? undefined
						: findVersion(sharedApp, linked.instanceId)?.version;
				receive([gameLink({ appId: sharedApp.id, instanceId: version })]);
			}
		} catch (err) {
			await showError(err);
		} finally {
			setSaving(false);
		}
	};

	// A linked registry never replaces one that is already there, the
	// built-in one included. Only a shared game its kept copy lacks brings the
	// newer one, from the same address.
	const existing =
		preview && registries.find((registry) => registry.id === preview.id);
	const updates = !!sharedApp && existing?.url === preview?.url;
	const alreadyAdded = !!existing && !updates;

	return (
		<DeepLinkContext
			value={{
				launchRequest,
				takeLaunchRequest,
				requestLaunch,
				launchOnPage,
				launches,
				endLaunch,
				isLaunching,
			}}
		>
			{children}
			<Dialog
				id={REGISTRY_DIALOG}
				title={t(linked ? "deeplink.game.header" : "deeplink.registry.header")}
				description={t("deeplink.registry.description")}
				onClose={() => {
					fetchRun.current++;
					setRegistryUrl(undefined);
					setLinked(undefined);
					setPreview(null);
				}}
			>
				<div className="flex flex-col gap-1.5">
					{linked && fetchState === "ready" && preview && (
						<span
							className={`px-0.5 text-[13px] wrap-anywhere ${sharedApp ? "text-fg" : "text-warning"}`}
						>
							{sharedApp
								? t("deeplink.game.from", {
										game: sharedApp.name,
										registry: preview.name,
									})
								: t("deeplink.game.missing")}
						</span>
					)}
					<span className="rounded-field border border-line-field bg-well px-3 py-2 font-mono text-xs break-all text-fg-soft">
						{registryUrl}
					</span>
					{fetchState === "fetching" && (
						<span className="flex flex-row items-center gap-2 px-0.5 text-xs text-fg-subtle">
							<Spinner className="size-3 fill-spinner text-spinner-track" />
							{t("deeplink.registry.fetching")}
						</span>
					)}
					{fetchState === "ready" && preview && (
						<div className="flex flex-col gap-0.5 rounded-inset border border-line bg-tint-faint px-3 py-2">
							<span className="text-[13px] text-fg">{preview.name}</span>
							{preview.description && (
								<span className="text-xs leading-4.5 text-fg-subtle">
									{preview.description}
								</span>
							)}
							<span className="text-xs text-fg-faint">
								<RegistryCount registry={preview} />
							</span>
							{alreadyAdded && (
								<span className="text-xs text-warning">
									{t("settings.launcher.registry.add.already_added")}
								</span>
							)}
						</div>
					)}
					{fetchState === "error" && (
						<span className="px-0.5 text-xs wrap-anywhere text-danger-fg">
							{fetchError}
						</span>
					)}
				</div>
				<div className="flex flex-row justify-end gap-2">
					<Button size="sm" onClick={() => closeDialog(REGISTRY_DIALOG)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						size="sm"
						disabled={fetchState !== "ready" || alreadyAdded || saving}
						onClick={handleAdd}
					>
						{saving ? (
							<Spinner className="size-4 fill-on-accent text-on-accent/25" />
						) : (
							<RiAddLine />
						)}
						{sharedApp
							? t("deeplink.game.add")
							: t("settings.launcher.registry.add.button")}
					</Button>
				</div>
			</Dialog>
		</DeepLinkContext>
	);
};

export const useDeepLinks = () => {
	const context = useContext(DeepLinkContext);
	if (!context)
		throw new LauncherError(
			"errors.deeplink.manager_not_found",
			"useDeepLinks must be used within DeepLinkProvider",
		);
	return context;
};
