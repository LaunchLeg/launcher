import { useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { draftScope, useDraft } from "#components/settings/draft.js";
import { useToolGames } from "#components/shell/tools.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { entryExecutable, uninstallEntry } from "#lib/instance/uninstall.js";
import { settingsHome } from "#lib/settings/home.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

const DIALOG_ID = "uninstall-game-dialog";
const NOT_GAME = "errors.launcher.uninstall_not_game";

interface Asked {
	app: AppDetails;
	entry: LibraryEntry;
	// The game wasn't in its folder, so deleting that is asked about again
	folder?: boolean;
}

// Every menu and the settings open the one dialog
let asked: Asked | undefined;
const listeners = new Set<() => void>();
const publish = (next: typeof asked) => {
	asked = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Asks whether to uninstall a version of a game or tool, then does it. */
const openUninstallGame = (app: AppDetails, entry: LibraryEntry) => {
	flushSync(() => publish({ app, entry }));
	openDialog(DIALOG_ID);
};

const UninstallGameForm = ({ app, entry, folder }: Asked) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { entries, removeEntry } = useLibrary();
	const { downloads } = useLibraryGames();
	const { backupBefore } = useSaves();
	const runningGuard = useRunningGuard();
	const { appId, instanceId, installPath, own } = entry;
	const draft = useDraft(draftScope(appId, instanceId, "instance"), {});
	const [busy, setBusy] = useState(false);

	const uninstall = async () => {
		setBusy(true);
		try {
			const executable = entryExecutable(app, entry);
			if (
				executable &&
				(await runningGuard(appId, instanceId, installPath, executable))
			)
				return;
			// Without its backup the game stays as it is
			if (!own) await backupBefore(entry, "uninstall");
			await uninstallEntry(
				app,
				entry,
				{ entries, removeEntry },
				{ force: folder },
			);
			// Its settings may be open, with nothing left to apply them to
			draft.discard();
			closeDialog(DIALOG_ID);
			// The page of a game the player added goes with it; another's
			// settings give way to its page
			const { pathname, origin } = window.location;
			const page = `/apps/${appId}/instances/${instanceId}`;
			if (own) {
				if (pathname.startsWith(`/apps/${appId}/`)) navigate("/library");
			} else if (settingsHome(pathname) === new URL(page, origin).pathname)
				navigate(page);
		} catch (err) {
			const error = toLauncherError(err, "errors.launcher.uninstall_failed");
			if (error.key === NOT_GAME && !folder)
				publish({ app, entry, folder: true });
			else await showError(error, { params: { game: app.name } });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			{!own && !folder && (
				<p className="text-xs text-fg-faint wrap-anywhere">{installPath}</p>
			)}
			<div className="flex flex-row justify-end gap-2">
				<Button
					size="sm"
					disabled={busy}
					onClick={() => closeDialog(DIALOG_ID)}
				>
					{t("common.cancel")}
				</Button>
				<Button
					size="sm"
					variant="danger"
					disabled={busy || downloads.has(appId)}
					onClick={uninstall}
				>
					{own ? t("library.own.remove.button") : t("version.uninstall.button")}
				</Button>
			</div>
		</div>
	);
};

/** Uninstalling a game, from its menu or settings. Mounted once, in the app. */
const UninstallGameDialog = () => {
	const t = useTranslations();
	const { toolOf } = useRegistry();
	const toolGames = useToolGames();
	const current = useSyncExternalStore(subscribe, () => asked);

	const describe = ({ app, entry, folder }: Asked) => {
		if (folder)
			return t("settings.instance.uninstall_not_game", {
				path: entry.installPath,
			});
		if (entry.own) return t("library.own.remove.confirm");
		return toolOf(app.id)
			? t("settings.instance.uninstall_tool", {
					count: toolGames(app.id).length,
				})
			: t("settings.instance.uninstall.hint");
	};
	const nameOf = ({ app, entry }: Asked) =>
		app.instances.length > 1 && entry.instanceName
			? `${app.name} · ${entry.instanceName}`
			: app.name;

	return (
		<Dialog
			id={DIALOG_ID}
			width="sm"
			title={
				current?.entry.own
					? t("library.own.remove.label")
					: t("library.unlisted.uninstall", {
							name: current ? nameOf(current) : "",
						})
			}
			description={current && describe(current)}
			onClose={() => publish(undefined)}
		>
			{current && <UninstallGameForm {...current} />}
		</Dialog>
	);
};

export { openUninstallGame };
export default UninstallGameDialog;
