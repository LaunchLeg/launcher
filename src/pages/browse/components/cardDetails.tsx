import { RiPuzzle2Line } from "@remixicon/react";
import { useMemo } from "react";
import { useTagLabel } from "#components/ui/tags.js";
import { bytesToSize } from "#lib/core/utils.js";
import { hostVariants } from "#lib/instance/variants.js";
import { gameTags } from "#lib/library/tags.js";
import knownSize from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import type { AppDetails } from "#schema/registry.js";

const TAGS = 2;

/** What a game is, in a few words, over its card while it is pointed at. */
const CardDetails = ({ app }: { app: AppDetails }) => {
	const tagLabel = useTagLabel();
	const size = useMemo(() => {
		const instance = app.instances.find(({ hidden }) => !hidden);
		return instance && knownSize(instance, hostVariants(app, instance)[0], {});
	}, [app]);
	const tags = gameTags([app]).slice(0, TAGS);
	const hasMods = !!app.mods?.length;
	if (!tags.length && !size && !hasMods) return null;
	return (
		<>
			<span className="min-w-0 truncate">{tags.map(tagLabel).join(", ")}</span>
			<span className="ml-auto flex shrink-0 flex-row items-center gap-1.5 tabular-nums">
				{size && bytesToSize(size.bytes)}
				{hasMods && <RiPuzzle2Line className="size-3.5" />}
			</span>
		</>
	);
};

export default CardDetails;
