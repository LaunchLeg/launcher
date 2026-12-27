import { useEffect, useRef } from "react";
import { navigate } from "wouter/use-browser-location";
import { useInstance } from "#components/providers/instance.js";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { routeFor } from "#lib/system/links.js";
import { revealForTray } from "#lib/system/tray.js";
import useInstanceDownloads from "#pages/apps/[appId]/instances/[instanceId]/hooks/downloads.js";
import useInstallFolder from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import useInstallCheck from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import usePickState from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import usePlay from "#pages/apps/[appId]/instances/[instanceId]/hooks/play.js";
import useGameTools from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import useVariant from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";

const noop = () => {};

/** One launch, by what the game's page would do. Shows nothing. */
const Launch = (target: LaunchTarget) => {
	const { appId, instanceId } = target;
	const { endLaunch, launchOnPage } = useDeepLinks();
	const pickState = usePickState(appId, instanceId);
	const folder = useInstallFolder(appId, instanceId, pickState.pickedTool);
	const { downloadsIdle } = useInstanceDownloads(
		appId,
		instanceId,
		folder.instanceDir,
	);
	const install = useInstallCheck({
		...target,
		folder,
		downloadsIdle,
		onCheck: noop,
	});
	const { noTool } = useGameTools({ ...target, folder, pickState });
	const { variant } = useVariant({
		...target,
		pickState,
		installed: install.installed,
		noTool,
	});
	const asked = useRef(false);
	const { startGame } = usePlay({
		...target,
		folder,
		install,
		// The launch looks for them itself
		outdated: [],
		variant,
		onAsk: () => {
			asked.current = true;
		},
	});

	const begun = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, with what was known when it was asked for
	useEffect(() => {
		// StrictMode mounts twice
		if (begun.current) return;
		begun.current = true;
		startGame().then((settled) => {
			endLaunch(appId, instanceId);
			// Settled in place, a game started: nothing to show
			if (asked.current || !settled) revealForTray();
			// The page asks the question, or shows what keeps it from starting
			if (asked.current) launchOnPage(appId, instanceId);
			else if (!settled)
				navigate(routeFor({ kind: "instance", appId, instanceId }) ?? "/");
		});
	}, []);
	return null;
};

const Waiting = ({
	appId,
	instanceId,
}: {
	appId: string;
	instanceId: string;
}) => {
	const { loading } = useRegistry();
	const library = useLibrary();
	const { endLaunch, launchOnPage } = useDeepLinks();
	const { appData, instanceData } = useInstance(appId, instanceId);
	const known = !!appData && !!instanceData;
	const gone = !loading && !library.loading && !known;
	useEffect(() => {
		if (!gone) return;
		endLaunch(appId, instanceId);
		revealForTray();
		launchOnPage(appId, instanceId);
	}, [gone, appId, instanceId, endLaunch, launchOnPage]);
	if (loading || library.loading || !known) return null;
	return (
		<Launch
			appId={appId}
			instanceId={instanceId}
			appData={appData}
			instanceData={instanceData}
		/>
	);
};

/**
 * The launches asked for away from their game's page, such as in the
 * Library: the player stays there, and the page opens only when it has to
 * ask something or the game didn't start. Mounted once, in the app.
 */
const BackgroundLaunches = () => {
	const { launches } = useDeepLinks();
	return launches.map(({ appId, instanceId }) => (
		<Waiting
			key={`${appId}/${instanceId}`}
			appId={appId}
			instanceId={instanceId}
		/>
	));
};

export default BackgroundLaunches;
