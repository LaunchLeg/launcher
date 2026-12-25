import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { TOOL_VERSION } from "#lib/tools/core.js";
import type { ToolDetails } from "#schema/registry.js";

interface GamesFolderHintProps {
	// The tool whose games folder the game has to be in
	tool: Pick<ToolDetails, "id" | "name">;
	// Before the tool's settings open
	onLeave?: () => void;
}

/** Why a game its tool wants in one place has no folder to pick. */
const GamesFolderHint = ({ tool, onLeave }: GamesFolderHintProps) => {
	const t = useTranslations();
	return (
		<>
			{t("tools.games_folder.hint", { tool: tool.name })}{" "}
			<Link
				to={`~/apps/${tool.id}/instances/${TOOL_VERSION}/settings/app`}
				onClick={onLeave}
				className="text-accent-300 hover:text-accent-200 hover:underline"
			>
				{t("tools.games_folder.open", { tool: tool.name })}
			</Link>
		</>
	);
};

export default GamesFolderHint;
