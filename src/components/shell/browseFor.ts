import { useLocation } from "wouter";
import { useWithoutBrowse } from "#components/shell/games.js";
import browseMemory from "#components/shell/memory.js";

/**
 * Opens Browse listing every game with a tag or for a platform, from the top
 * and with the other filters off. Undefined where there is no Browse page.
 */
const useBrowseFor = () => {
	const [, navigate] = useLocation();
	const withoutBrowse = useWithoutBrowse();
	if (withoutBrowse) return undefined;
	return ({ tag, platform = "" }: { tag?: string; platform?: string }) => {
		browseMemory.query = "";
		browseMemory.hideLibrary = false;
		browseMemory.mods = false;
		browseMemory.playable = false;
		browseMemory.platform = platform;
		browseMemory.tags = tag ? [tag] : [];
		browseMemory.scroll.delete("");
		navigate("~/browse");
	};
};

export default useBrowseFor;
