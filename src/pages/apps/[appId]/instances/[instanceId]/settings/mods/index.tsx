import { RiDownloadLine, RiLockLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useParams } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useInstance } from "#components/providers/instance.js";
import { useLibrary } from "#components/providers/library.js";
import { useRunning, useRunningGuard } from "#components/providers/running.js";
import {
	draftScope,
	PendingBar,
	useDraft,
} from "#components/settings/draft.js";
import { openDialog } from "#components/ui/dialog.js";
import { Notice } from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { currentVariant } from "#lib/instance/variants.js";
import {
	availableMods,
	instanceExecutable,
	matchesSearch,
} from "#lib/mods/core.js";
import { localKey, savedDraft } from "#lib/mods/draft.js";
import { usableLocalModsOf } from "#lib/mods/local.js";
import { type ProfileIssue, readProfileFile } from "#lib/mods/profiles.js";
import type { LeftFiles } from "#lib/mods/takeOut.js";
import { isJson, useDropTarget } from "#lib/system/fileDrop.js";
import modActions from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/actions.js";
import { SITES_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/browser.js";
import {
	useConfigValues,
	useEditableFiles,
	useOnDisk,
	useSelectedMod,
	useSharedFiles,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/hooks.js";
import LocalMods, {
	ARCHIVE,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/local.js";
import {
	AllOffNotice,
	IssuesNotice,
	LeftNotice,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/notices.js";
import ModOrderDialog from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/order.js";
import ModProfilesDialog from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/profiles.js";
import ModSections from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/sections.js";
import SelectedModDialog from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/selected.js";
import {
	useModSources,
	useSiteUpdates,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/sites.js";
import ModToolbar, {
	type Filter,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/toolbar.js";
import { modsView } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/view.js";
import { isPending as isPendingItem } from "#schema/download.js";
import type { ModProfileData } from "#schema/modProfile.js";

const ModsSettings = () => {
	const { appId, instanceId } = useParams<{
		appId: string;
		instanceId: string;
	}>();

	const { getEntry, updateEntry } = useLibrary();
	const { downloadState, enqueue } = useDownload();
	const { isRunning } = useRunning();
	const blockedByRunningGame = useRunningGuard();
	const t = useTranslations();
	const { showError } = useErrors();

	const { appData, instanceData, entry } = useInstance(appId, instanceId);

	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<Filter>("all");
	const [applying, setApplying] = useState(false);
	// What the last Apply left in the folder, and what of the last profile
	// used could not be
	const [left, setLeft] = useState<LeftFiles | undefined>();
	const [issues, setIssues] = useState<
		{ name: string; issues: ProfileIssue[] } | undefined
	>();

	const installPath = entry?.installPath;
	// The installed variant, else the one this machine would install. Mods
	// only offer and download the files that belong to it.
	const variant =
		appData && instanceData
			? currentVariant(appData, instanceData, entry)
			: undefined;
	const executable =
		appData && instanceData && variant
			? instanceExecutable(appData, instanceData, entry, variant)
			: undefined;
	const installed = useOnDisk(installPath, executable);

	const mods =
		appData && instanceData && variant
			? availableMods(appData, instanceData, variant)
			: [];
	const modSources = useModSources(appData, instanceData, variant);
	// None when the brand doesn't let users add mods of their own
	const localMods = usableLocalModsOf(entry);
	const updates = useSiteUpdates(localMods, modSources);

	// The downloads and patches still to come into the folder
	const pendingHere = downloadState.filter(
		(item) => item.installDir === installPath && isPendingItem(item),
	).length;

	// Read again whenever mods came or went
	const modsOnDisk = JSON.stringify([
		entry?.mods,
		localMods.map((mod) => [mod.id, mod.enabled]),
		entry?.modOrder,
		pendingHere,
		applying,
	]);
	const sharedFiles = useSharedFiles(
		appId,
		instanceId,
		installPath,
		modsOnDisk,
	);

	// Every change here (switches, versions, settings, the user's own mods)
	// is a draft until applied; it stays while another section is open
	const draft = useDraft(
		draftScope(appId, instanceId, "mods"),
		savedDraft(mods, localMods, entry, variant),
	);

	const { selected, tab, setTab, openDetails } = useSelectedMod(mods);
	const current = useConfigValues(selected, {
		installPath,
		installed,
		variant,
		settingsKey: JSON.stringify(
			selected ? entry?.modSettings?.[selected.id] : undefined,
		),
		writing: pendingHere > 0,
	});
	const { editable, anyKept, readAgain } = useEditableFiles(selected, {
		tab,
		installPath,
		variant,
	});

	// Mods write into the game folder, which a running game has locked
	const gameRunning = isRunning(appId, instanceId);
	const frozen = gameRunning || applying;
	// A mod of the user's being added, with the archive dropped on the page
	const [adding, setAdding] = useState<{ archive?: string } | undefined>();
	const [browsing, setBrowsing] = useState(false);
	const [busyLocal, setBusyLocal] = useState(false);
	const [droppedProfile, setDroppedProfile] = useState<string | undefined>();
	const startAdding = (archive?: string) => {
		// Their list is hidden among the others
		if (filter === "registry" || filter === "updates") setFilter("all");
		setAdding({ archive });
	};
	useDropTarget({
		accepts: (path) =>
			!!entry && (isJson(path) || (BRAND.customMods && ARCHIVE.test(path))),
		onDrop: async (path) => {
			if (!isJson(path)) {
				if (frozen) return true;
				startAdding(path);
				return true;
			}
			const profile = await readProfileFile(path);
			if (profile) setDroppedProfile(profile);
			return !!profile;
		},
	});

	if (!appId || !instanceId || !appData || !instanceData) return null;

	if (!entry) {
		return (
			<Notice icon={<RiDownloadLine />}>
				{mods.length
					? t("settings.mods.not_in_library")
					: t("settings.mods.none")}
			</Notice>
		);
	}

	const view = modsView({
		appData,
		instanceData,
		entry,
		variant,
		mods,
		localMods,
		draft,
		downloadState,
		sharedFiles,
		frozen,
		t,
	});
	const { wanted, wantedLocal, rules } = view;
	const { modsBefore } = entry;

	const { apply, blocked, settle, takeOutLocal, verify, restoreDefaults } =
		modActions({
			target: { appId, instanceId, appData, instanceData },
			entry,
			variant,
			mods,
			localMods,
			rules,
			draft,
			executable,
			installed,
			// An instance that is still downloading was queued before these mods
			// were enabled, so they have to follow it explicitly.
			installing: downloadState.some(
				(item) =>
					!item.modId &&
					item.installDir === entry.installPath &&
					isPendingItem(item),
			),
			getEntry,
			updateEntry,
			enqueue,
			blockedByRunningGame,
			showError,
			setApplying,
			setLeft,
			clearIssues: () => setIssues(undefined),
			onFilesChanged: readAgain,
		});

	// Puts a profile's mods in the draft, and says what of it can't be used
	const takeProfile = (name: string, data: ModProfileData) => {
		const found = view.takeSelection(data);
		setIssues(found.length ? { name, issues: found } : undefined);
	};

	// Filtering and search
	const showRegistry = filter !== "yours" && filter !== "updates";
	const showLocal = BRAND.customMods && filter !== "registry";
	const search = query.trim();
	const visible = showRegistry
		? mods.filter(
				(mod) => matchesSearch(mod, query) && (filter !== "on" || wanted(mod)),
			)
		: [];
	const visibleLocal = showLocal
		? localMods.filter(
				(mod) =>
					mod.name.toLowerCase().includes(search.toLowerCase()) &&
					(filter !== "on" || wantedLocal(mod)) &&
					(filter !== "updates" || updates.has(mod.id)),
			)
		: [];

	return (
		<div className="flex flex-col gap-4">
			<ModToolbar
				query={query}
				onQuery={setQuery}
				filter={filter}
				onFilter={setFilter}
				enabled={view.enabledCount}
				total={mods.length}
				updates={
					BRAND.customMods && modSources.length ? updates.size : undefined
				}
				onAdd={() => startAdding()}
				onBrowse={
					modSources.length
						? () => {
								setBrowsing(true);
								openDialog(SITES_DIALOG);
							}
						: undefined
				}
				addDisabled={frozen || busyLocal}
				onAllOff={frozen ? undefined : view.turnAllOff}
			/>

			{modsBefore && (
				<AllOffNotice
					disabled={frozen}
					onBack={() =>
						takeProfile(t("settings.mods.all_off.back"), modsBefore)
					}
					onForget={() =>
						updateEntry(appId, instanceId, { modsBefore: undefined }).catch(
							(err) => showError(err),
						)
					}
				/>
			)}
			{issues && (
				<IssuesNotice {...issues} onClose={() => setIssues(undefined)} />
			)}
			{left && (
				<LeftNotice
					left={left}
					disabled={frozen}
					onVerify={() => {
						verify().catch((err) => showError(err));
					}}
					onClose={() => setLeft(undefined)}
				/>
			)}

			{gameRunning && (
				<div className="flex flex-row items-center gap-2 px-0.5 text-xs text-fg-subtle">
					<RiLockLine className="size-3.5 shrink-0 text-fg-faint" />
					{t("settings.mods.running")}
				</div>
			)}

			<ModSections
				list={visible}
				groups={appData.modGroups ?? []}
				showRegistry={showRegistry}
				empty={
					mods.length
						? search
							? t("settings.mods.no_match", { query: search })
							: t("settings.mods.no_filter_match")
						: t("settings.mods.none")
				}
				view={view}
				onOpen={openDetails}
			/>

			{BRAND.customMods && (
				<LocalMods
					listed={showLocal && (visibleLocal.length > 0 || !showRegistry)}
					updates={updates}
					busy={busyLocal}
					onBusy={setBusyLocal}
					browsing={browsing}
					onBrowsed={() => setBrowsing(false)}
					modKey={{ appId, instanceId }}
					installPath={entry.installPath}
					sources={modSources}
					blocked={blocked}
					takeOut={takeOutLocal}
					onRemoved={() => {
						settle().catch((err) => showError(err));
					}}
					mods={visibleLocal}
					all={localMods}
					wanted={wantedLocal}
					pending={(mod) => draft.isPending(localKey(mod.id))}
					onToggle={(mod, on) => draft.set(localKey(mod.id), on)}
					disabled={frozen}
					adding={adding}
					onAdding={() => setAdding(undefined)}
				/>
			)}

			<span className="px-0.5 text-xs leading-4.5 text-fg-faint">
				{t("settings.mods.removal_hint")}
			</span>

			<PendingBar
				count={draft.count}
				applying={applying}
				blocked={gameRunning}
				onDiscard={draft.discard}
				onApply={apply}
			/>

			<ModOrderDialog
				mods={view.wantedOrder.map((id) => ({ id, name: view.nameById(id) }))}
				files={sharedFiles}
				moved={view.movedInOrder}
				onOrder={view.setOrder}
				onReset={view.resetOrder}
				disabled={frozen}
			/>
			<ModProfilesDialog
				appId={appId}
				current={view.selection}
				onUse={(profile) => takeProfile(profile.name, profile.data)}
				disabled={frozen}
				dropped={droppedProfile}
				onDropTaken={() => setDroppedProfile(undefined)}
			/>
			<SelectedModDialog
				mod={selected}
				view={view}
				tab={tab}
				onTab={setTab}
				current={current}
				editable={editable}
				onRestore={
					selected && anyKept ? () => restoreDefaults(selected) : undefined
				}
			/>
		</div>
	);
};

export default ModsSettings;
