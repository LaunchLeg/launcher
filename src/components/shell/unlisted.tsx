import {
	RiDeleteBinLine,
	RiFolderOpenLine,
	RiPlayFill,
	RiStopFill,
} from "@remixicon/react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { openStartFailed } from "#components/dialogs/startFailed.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning, useRunningGuard } from "#components/providers/running.js";
import useFolderSizes from "#components/shell/sizes.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import HoldButton from "#components/ui/holdButton.js";
import { settingsCard } from "#components/ui/settings.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import { uninstallEntry } from "#lib/instance/uninstall.js";
import { entryVariant } from "#lib/instance/variants.js";
import { startInstance } from "#lib/launch/instance.js";
import { entryVersion } from "#lib/library/renamed.js";
import {
	rememberedChange,
	unlistedApp,
	unlistedStartFile,
} from "#lib/library/unlisted.js";
import { openPath } from "#lib/system/open.js";
import { TOOL_VERSION } from "#lib/tools/core.js";
import useUmuOffer from "#pages/apps/[appId]/instances/[instanceId]/hooks/umuOffer.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

const UNINSTALL_DIALOG = "unlisted-uninstall-dialog";
const NOT_GAME = "errors.launcher.uninstall_not_game";

/**
 * Keeps in each library entry what it is shown and started by once no registry
 * lists it.
 */
export const RememberGames = () => {
	const { apps, isUnlisted, loading } = useRegistry();
	const { entries, updateEntry } = useLibrary();
	useEffect(() => {
		if (loading) return;
		for (const entry of entries)
			if (
				!isUnlisted(entry.appId, entry.instanceId) &&
				rememberedChange(apps, entry)
			)
				updateEntry(
					entry.appId,
					entry.instanceId,
					// As the entry is when its turn comes
					(now) => rememberedChange(apps, now) ?? {},
				).catch((err) => console.warn("Remembering a game failed:", err));
	}, [apps, entries, isUnlisted, loading, updateEntry]);
	return null;
};

/** The installed games no registry lists: starting, finding and removing them. */
const UnlistedGames = ({ entries: listed }: { entries: LibraryEntry[] }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { tools } = useRegistry();
	const library = useLibrary();
	const running = useRunning();
	const runningGuard = useRunningGuard();
	const { downloadState } = useDownload();
	const { offerUmu, umuDialog } = useUmuOffer();
	const sizes = useFolderSizes(listed.map((entry) => entry.installPath));
	// One launch, stop or uninstall at a time
	const [busy, setBusy] = useState(false);
	const acting = useRef(false);
	// What the dialog asks about; `folder`: the game wasn't in its folder, so
	// deleting that is asked about again
	const [removing, setRemoving] = useState<LibraryEntry>();
	const [folder, setFolder] = useState(false);

	const act = async (
		entry: LibraryEntry,
		defaultKey: string,
		action: () => Promise<void>,
	) => {
		if (acting.current) return;
		acting.current = true;
		setBusy(true);
		try {
			await action();
		} catch (err) {
			await showError(err, { defaultKey, params: { game: entry.appName } });
		} finally {
			acting.current = false;
			setBusy(false);
		}
	};

	const blocked = async (entry: LibraryEntry) => {
		const file = unlistedStartFile(entry);
		return (
			!!file &&
			runningGuard(entry.appId, entry.instanceId, entry.installPath, file)
		);
	};

	const launch = (entry: LibraryEntry, file: string) =>
		act(entry, "errors.launcher.launch_failed", async () => {
			if (await blocked(entry)) return;
			const appData = unlistedApp(entry);
			await startInstance(
				{
					appId: entry.appId,
					instanceId: entry.instanceId,
					appData,
					instanceData: appData.instances[0],
					linkArgs: [],
					library,
					offerUmu,
					running,
					startFailed: openStartFailed,
					tools: { list: tools },
				},
				{
					dir: entry.installPath,
					variant: entryVariant(entry) ?? "windows",
					executable: file,
					entry,
				},
			);
		});

	const uninstall = (entry: LibraryEntry) =>
		act(entry, "errors.launcher.uninstall_failed", async () => {
			if (await blocked(entry)) return;
			try {
				await uninstallEntry(unlistedApp(entry), entry, library, {
					// The question named the folder when nothing says what the
					// game is
					force: folder || !unlistedStartFile(entry),
				});
			} catch (err) {
				if (toLauncherError(err).key !== NOT_GAME) throw err;
				setFolder(true);
				return;
			}
			closeDialog(UNINSTALL_DIALOG);
		});

	return (
		<section className="flex flex-col gap-2.5">
			<div className="flex flex-row flex-wrap items-baseline gap-x-2.5">
				<h2 className="type-heading text-base text-fg-strong">
					{t("library.unlisted.title")}
				</h2>
				<span className="text-[13px] text-fg-faint tabular-nums">
					{listed.length}
				</span>
				<p className="basis-full text-[13px] text-fg-subtle">
					{t("library.unlisted.description")}
				</p>
			</div>
			<ul className={settingsCard}>
				{listed.map((entry) => {
					const { appId, instanceId, installPath } = entry;
					const file = unlistedStartFile(entry);
					const playing = running.isRunning(appId, instanceId);
					const starting = running.isStarting(appId, instanceId);
					// Files still go into its folder
					const downloading = downloadState.some(
						(item) => item.installDir === installPath && isPending(item),
					);
					const size = sizes.get(installPath);
					return (
						<li
							key={`${appId}/${instanceId}`}
							className="flex flex-row flex-wrap items-center gap-x-6 gap-y-2 px-3 py-2"
						>
							<div className="flex min-w-0 grow basis-48 flex-col">
								<span className="truncate text-sm font-medium text-fg">
									{entry.appName}
								</span>
								<span className="truncate text-xs leading-4.5 text-fg-faint tabular-nums">
									{[
										playing && t("library.playing_now"),
										instanceId === TOOL_VERSION
											? t("version.tool")
											: entry.instanceName
												? `${entry.instanceName}, ${t("version.label", { version: entryVersion(entry) })}`
												: t("version.label", { version: entryVersion(entry) }),
										size && bytesToSize(size),
										!playing && !file && t("library.unlisted.no_file"),
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</div>
							<div className="flex shrink-0 flex-row flex-wrap items-center gap-1.5">
								{file &&
									(playing ? (
										<HoldButton
											size="sm"
											variant="danger"
											disabled={busy}
											onHold={() =>
												act(entry, "errors.launcher.stop_failed", () =>
													running.stop(appId, instanceId, installPath, file),
												)
											}
										>
											<RiStopFill />
											{t("version.stop")}
										</HoldButton>
									) : (
										<Button
											size="sm"
											variant="primary"
											disabled={busy || starting || downloading}
											onClick={() => launch(entry, file)}
										>
											<RiPlayFill />
											{starting ? t("version.starting") : t("version.launch")}
										</Button>
									))}
								<Button
									size="sm"
									onClick={() =>
										openPath(installPath).catch((err) =>
											showError(err, {
												defaultKey: "errors.launcher.open_folder_failed",
											}),
										)
									}
								>
									<RiFolderOpenLine />
									{t("cards.open_folder")}
								</Button>
								<Button
									size="sm"
									variant="destructive"
									disabled={busy || playing || starting || downloading}
									onClick={() => {
										setRemoving(entry);
										setFolder(false);
										openDialog(UNINSTALL_DIALOG);
									}}
								>
									<RiDeleteBinLine />
									{t("version.uninstall.button")}
								</Button>
							</div>
						</li>
					);
				})}
			</ul>
			<Dialog
				id={UNINSTALL_DIALOG}
				width="sm"
				title={t("library.unlisted.uninstall", {
					name: removing?.appName ?? "",
				})}
				description={
					removing &&
					(folder
						? t("settings.instance.uninstall_not_game", {
								path: removing.installPath,
							})
						: unlistedStartFile(removing)
							? t("library.unlisted.uninstall_hint", {
									path: removing.installPath,
								})
							: t("library.unlisted.uninstall_unknown", {
									path: removing.installPath,
								}))
				}
			>
				<div className="flex flex-row justify-end gap-1.5">
					<Button size="sm" onClick={() => closeDialog(UNINSTALL_DIALOG)}>
						{t("common.cancel")}
					</Button>
					<Button
						size="sm"
						variant="danger"
						disabled={busy}
						onClick={() => removing && uninstall(removing)}
					>
						{t("version.uninstall.button")}
					</Button>
				</div>
			</Dialog>
			{umuDialog}
		</section>
	);
};

export default UnlistedGames;
