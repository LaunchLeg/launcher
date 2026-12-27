import { RiDownloadLine } from "@remixicon/react";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { installTool } from "#lib/tools/install.js";
import type { ToolDetails } from "#schema/registry.js";

/**
 * A game a tool opens, started without the tool: offers to install it.
 * `offerTool` resolves true once the tool is installed, false when the
 * question was closed or the install failed (the download manager says
 * why). `toolDialog` is the question, to render with the page. With `onAsk` it
 * is called in place of the question, and nothing launches.
 */
const useToolOffer = (onAsk?: () => void) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const library = useLibrary();
	const { enqueue } = useDownload();
	const [offer, setOffer] = useState<{ tool: string; game: string }>();
	const answer = useRef<((go: boolean) => void) | undefined>(undefined);

	const answerTool = (go: boolean) => {
		const resolve = answer.current;
		// Cleared first: closing the dialog answers again, with false
		answer.current = undefined;
		closeDialog("tool-dialog");
		resolve?.(go);
	};
	const offerTool = async (tool: ToolDetails, game: string) => {
		if (onAsk) {
			onAsk();
			return false;
		}
		setOffer({ tool: tool.name, game });
		const go = await new Promise<boolean>((resolve) => {
			answer.current = resolve;
			openDialog("tool-dialog");
		});
		if (!go) return false;
		try {
			return await installTool(tool, { ...library, enqueue });
		} catch (err) {
			await showError(err, { params: { tool: tool.name } });
			return false;
		}
	};

	const toolDialog = (
		<Dialog
			id="tool-dialog"
			width="md"
			title={t("tools.offer.header", { tool: offer?.tool ?? "" })}
			description={t("tools.offer.description", {
				tool: offer?.tool ?? "",
				game: offer?.game ?? "",
			})}
			onClose={() => answerTool(false)}
		>
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={() => answerTool(false)}>
					{t("common.cancel")}
				</Button>
				<Button variant="primary" size="sm" onClick={() => answerTool(true)}>
					<RiDownloadLine />
					{t("tools.offer.install", { tool: offer?.tool ?? "" })}
				</Button>
			</div>
		</Dialog>
	);

	return { offerTool, toolDialog };
};

export default useToolOffer;
