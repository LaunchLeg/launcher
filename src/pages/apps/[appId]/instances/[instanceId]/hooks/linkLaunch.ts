import { useEffect, useRef, useState } from "react";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { closeDialog, openDialog } from "#components/ui/dialog.js";
import { LAUNCH_LINK_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/components/launchLink.js";

/**
 * Starts the instance when a link, or a Launch button elsewhere in the
 * launcher, asked for it. `linkArgs` are the parameters the dialog asks about.
 */
const useLinkLaunch = (
	appId: string,
	instanceId: string,
	startGame: (linkArgs?: string[], fromLink?: boolean) => Promise<unknown>,
) => {
	const { loading } = useRegistry();
	const library = useLibrary();

	// A launch a link asked for (see components/providers/links). Waits for the registry
	// and the library; the launch itself checks the install. With
	// extra parameters it asks first, showing them exactly as they are passed.
	const { launchRequest, takeLaunchRequest } = useDeepLinks();
	const startGameRef = useRef(startGame);
	startGameRef.current = startGame;
	const [linkArgs, setLinkArgs] = useState<string[]>([]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: parameters a link gave belong to its instance only
	useEffect(() => {
		closeDialog(LAUNCH_LINK_DIALOG);
		setLinkArgs([]);
	}, [appId, instanceId]);
	// Launching needs no Steam account: a download that does asks for the
	// sign-in itself.
	useEffect(() => {
		if (!launchRequest || loading || library.loading) return;
		const request = takeLaunchRequest(appId, instanceId);
		if (!request) return;
		if (request.args.length) {
			setLinkArgs(request.args);
			openDialog(LAUNCH_LINK_DIALOG);
		} else startGameRef.current([], !request.inApp);
	}, [
		appId,
		instanceId,
		loading,
		library.loading,
		launchRequest,
		takeLaunchRequest,
	]);

	return { linkArgs, setLinkArgs };
};

export default useLinkLaunch;
