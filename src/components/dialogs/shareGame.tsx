import { RiCheckLine, RiFileCopyLine } from "@remixicon/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { useRegistry } from "#components/providers/registry.js";
import Button from "#components/ui/button.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { shareGame } from "#lib/system/share.js";
import type { AppDetails } from "#schema/registry.js";

const SHARE_DIALOG = "share-game-dialog";
const COPIED_MS = 2000;

interface SharedGame {
	app: AppDetails;
	instanceId?: string;
}

// The game the dialog is about: any menu opens the one dialog
let shared: SharedGame | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Shows the link to a game, or to one version of it. */
const openShareGame = (app: AppDetails, instanceId?: string) => {
	shared = { app, instanceId };
	for (const listener of listeners) listener();
	openDialog(SHARE_DIALOG);
};

/** A game's link to copy, and who it works for. Mounted once, in the app. */
const ShareGameDialog = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { registryOf } = useRegistry();
	const game = useSyncExternalStore(subscribe, () => shared);
	const registry = game && registryOf(game.app.id);
	const share = game && shareGame(game.app.id, game.instanceId, registry?.url);

	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
		return () => window.clearTimeout(timer);
	}, [copied]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(share?.link ?? "");
			setCopied(true);
		} catch (err) {
			await showError(err);
		}
	};

	return (
		<Dialog
			id={SHARE_DIALOG}
			title={t("share.title", { game: game?.app.name ?? "" })}
			description={t("share.description")}
			onClose={() => setCopied(false)}
		>
			<div className="flex flex-col gap-1.5">
				<span className="max-h-32 overflow-y-auto rounded-field border border-line-field bg-well px-3 py-2 font-mono text-xs break-all text-fg-soft select-text">
					{share?.link}
				</span>
				{share && share.reach !== "builtin" && (
					<span
						className={`px-0.5 text-xs leading-4.5 wrap-anywhere ${share.reach === "anyone" ? "text-fg-subtle" : "text-warning"}`}
					>
						{t(`share.${share.reach}`, { registry: registry?.name ?? "" })}
					</span>
				)}
			</div>
			<Button
				variant="primary"
				size="sm"
				className="place-self-end"
				onClick={copy}
			>
				{copied ? <RiCheckLine /> : <RiFileCopyLine />}
				<span aria-live="polite">
					{copied ? t("share.copied") : t("share.copy")}
				</span>
			</Button>
		</Dialog>
	);
};

export { openShareGame };
export default ShareGameDialog;
