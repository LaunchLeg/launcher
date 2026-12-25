import {
	RiFileCopy2Line,
	RiFolderTransferLine,
	RiGithubLine,
	RiGitRepositoryLine,
	RiGlobalLine,
	RiHammerLine,
	RiNodeTree,
	RiSteamFill,
} from "@remixicon/react";
import type { ComponentType } from "react";
import { useTranslations } from "use-intl";
import { useQueueState } from "#components/download/state.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { pageFileName } from "#lib/download/hosts.js";
import {
	actionsLabel,
	fileNameFromUrl,
	releaseLabel,
	requestLabel,
	torrentLabel,
} from "#lib/download/index.js";
import { activeWork, PHASE_KEYS } from "#lib/download/work.js";
import { MOD_RUN_PREFIX } from "#lib/mods/core.js";
import { localModsOf } from "#lib/mods/local.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";
import { LOCAL_MOD_PREFIX } from "#schema/library.js";

/** What the queue says of its items: how each one is doing, and what it is. */
const useItemTexts = (pending: DownloadItem[]) => {
	const t = useTranslations();
	const stateText = useQueueState();
	const { entries } = useLibrary();
	const { apps } = useRegistry();

	const statusText = (item: DownloadItem) => {
		const state = stateText(item);
		if (state) return state;
		if (item.waitingOn) return t("version.status.challenge");
		if (item.moveTo && item.status !== DownloadStatus.Queued)
			return t("version.status.moving");
		if (item.copyFrom && item.status !== DownloadStatus.Queued)
			return t("version.status.copying");
		const work = activeWork(item);
		if (work) return t(PHASE_KEYS[work.phase]);
		switch (item.status) {
			case DownloadStatus.Downloading:
				return t("version.status.downloading");
			case DownloadStatus.Patching:
				return t("version.status.patching");
			case DownloadStatus.Failed:
				return item.error
					? t("version.status.failed")
					: t("settings.downloads.queue.held");
			case DownloadStatus.Queued:
				return t("version.status.queued", {
					position: pending.findIndex((i) => i.id === item.id) + 1,
					total: pending.length,
				});
			default:
				return t("version.status.preparing");
		}
	};

	// What an item is: the game's files, a mod, or a patch, and where its
	// files come from
	const describe = (
		item: DownloadItem,
	): {
		title: string;
		source?: string;
		icon: ComponentType<{ className?: string }>;
	} => {
		if (item.moveTo)
			return {
				title: t("settings.downloads.queue.move"),
				source: item.moveTo,
				icon: RiFolderTransferLine,
			};
		if (item.copyFrom)
			return {
				title: t("settings.downloads.queue.steam_copy"),
				source: item.copyFrom,
				icon: RiFileCopy2Line,
			};
		if (item.patch) {
			// A mod's own runs: its tasks, its settings, its cleanup when it is
			// turned off, or its old version's
			const id = item.patch.id;
			const source = !id.startsWith(MOD_RUN_PREFIX)
				? t("settings.downloads.queue.patch")
				: id.endsWith(":settings")
					? t("settings.downloads.queue.mod_settings")
					: id.endsWith(":off")
						? t("settings.downloads.queue.mod_off")
						: id.endsWith(":cleanup")
							? t("settings.downloads.queue.mod_version")
							: t("settings.downloads.queue.mod_tasks");
			return {
				title: item.patch.name ?? item.patch.id,
				source,
				icon: RiHammerLine,
			};
		}
		const entry = entries.find((e) => e.installPath === item.installDir);
		const app = apps.find((a) => a.id === entry?.appId);
		const mod = item.modId
			? app?.mods?.find((m) => m.id === item.modId)
			: undefined;
		// A mod of the user's downloads into the launcher's folder for it
		const local = item.modId?.startsWith(LOCAL_MOD_PREFIX)
			? entries.flatMap((e) => localModsOf(e)).find((m) => m.id === item.modId)
			: undefined;
		const title = item.modId
			? (mod?.name ?? local?.name ?? item.modId)
			: t("settings.downloads.queue.game_files");
		const dl = item.download;
		switch (dl?.source) {
			case "steam":
				return {
					title,
					source: t("settings.downloads.queue.steam", { depot: dl.depotId }),
					icon: RiSteamFill,
				};
			case "https": {
				let name = dl.url;
				try {
					name = fileNameFromUrl(dl.url);
				} catch {
					// Shown as it is
				}
				return { title, source: name, icon: RiGlobalLine };
			}
			case "page":
				return {
					title,
					source: pageFileName(dl) ?? dl.url,
					icon: RiGlobalLine,
				};
			case "release":
				return {
					title,
					source: releaseLabel(dl),
					icon:
						(dl.provider ?? "github") === "github"
							? RiGithubLine
							: RiGitRepositoryLine,
				};
			case "actions":
				return { title, source: actionsLabel(dl), icon: RiGithubLine };
			case "request":
				return { title, source: requestLabel(dl), icon: RiGlobalLine };
			case "torrent":
				return { title, source: torrentLabel(dl.url), icon: RiNodeTree };
			default:
				return { title, icon: RiGlobalLine };
		}
	};

	return { statusText, describe };
};

type ItemTexts = ReturnType<typeof useItemTexts>;

export type { ItemTexts };
export { useItemTexts };
