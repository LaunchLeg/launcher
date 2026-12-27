import { useEffect } from "react";
import { useRegistry } from "#components/providers/registry.js";
import { markSeen, noteListed, useFresh } from "#lib/data/fresh.js";

/** Notes what the registries list, each time one changes. Mounted once. */
const FreshGames = () => {
	const { registries, loading } = useRegistry();
	useEffect(() => {
		if (!loading) noteListed(registries);
	}, [registries, loading]);
	return null;
};

/** A game whose page is open has been looked at, and stays so. */
const useSeen = (appId: string | undefined) => {
	const fresh = useFresh();
	const isFresh = !!appId && Object.hasOwn(fresh, appId);
	useEffect(() => {
		if (isFresh) markSeen(appId);
	}, [isFresh, appId]);
};

export { useSeen };
export default FreshGames;
