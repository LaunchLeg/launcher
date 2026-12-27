import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useTimeAgo } from "#components/shell/games.js";
import useFolderSizes from "#components/shell/sizes.js";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import { invokeCommand } from "#lib/core/errors.js";
import { bytesToSize } from "#lib/core/utils.js";
import { isInside } from "#lib/instance/move.js";
import Bar from "#pages/settings/sections/bar.js";
import LeftoversSection from "#pages/settings/sections/leftovers.js";
import type { LibraryEntry } from "#schema/library.js";

// In bytes, see src-tauri/src/files/usage.rs
interface Usage {
	installedMods: number;
	keptMods: number;
	saveBackups: number;
	cache: number;
	logs: number;
}

/** What the launcher and its games take on the disk, and what can go. */
const StorageSettings = () => {
	const t = useTranslations();
	const timeAgo = useTimeAgo();
	const { apps } = useRegistry();
	const { entries, loading } = useLibrary();
	const { downloadState } = useDownload();
	const [usage, setUsage] = useState<Usage>();
	// Counts the clean-ups, to measure again after each
	const [cleaned, setCleaned] = useState(0);
	const onCleaned = useCallback(() => setCleaned((count) => count + 1), []);

	// A game the player added is in a folder of theirs
	const byFolder = new Map<string, LibraryEntry[]>();
	for (const entry of entries)
		if (!entry.own)
			byFolder.set(entry.installPath, [
				...(byFolder.get(entry.installPath) ?? []),
				entry,
			]);
	const dirs = [...byFolder.keys()];
	const sizes = useFolderSizes(dirs);

	const asked = JSON.stringify([dirs, entries.map((entry) => entry.appId)]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: `cleaned` asks for it again
	useEffect(() => {
		if (loading) return;
		let live = true;
		const [folders, ids] = JSON.parse(asked) as [string[], string[]];
		invokeCommand<Usage>("disk_usage", {
			dirs: folders,
			apps: [...new Set(ids)],
		})
			.then((found) => {
				if (live) setUsage(found);
			})
			.catch((err) => console.warn("Measuring the disk space failed:", err));
		return () => {
			live = false;
		};
	}, [asked, loading, cleaned]);

	// A folder inside another game's is counted with it
	const inGames = dirs
		.filter(
			(dir) => !dirs.some((other) => other !== dir && isInside(dir, other)),
		)
		.reduce((sum, dir) => sum + (sizes.get(dir) ?? 0), 0);
	const parts = usage
		? ([
				["games", Math.max(0, inGames - usage.installedMods)],
				["mods", usage.installedMods + usage.keptMods],
				["saves", usage.saveBackups],
				["cache", usage.cache],
				["logs", usage.logs],
			] as const)
		: [];
	const total = parts.reduce((sum, [, bytes]) => sum + bytes, 0);

	const games = [...byFolder]
		.map(([dir, [entry, ...others]]) => ({
			dir,
			entry,
			size: sizes.get(dir),
			played: Math.max(
				...[entry, ...others].map(
					(e) => Date.parse(e.lastLaunchedAt ?? "") || 0,
				),
			),
		}))
		.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));

	return (
		<div className="flex flex-col gap-6">
			<SettingsSection
				title={t("settings.storage.parts.title")}
				footer={
					usage &&
					t("settings.storage.parts.total", { size: bytesToSize(total) })
				}
			>
				{usage ? (
					parts.map(([part, bytes]) => {
						const label = t(`settings.storage.parts.${part}`);
						return (
							<div
								key={part}
								className={`${settingsRow} flex flex-col gap-1.5`}
							>
								<div className="flex flex-row items-baseline justify-between gap-4">
									<span className="text-[13px] text-fg">{label}</span>
									<span className="shrink-0 text-xs text-fg-subtle tabular-nums">
										{bytesToSize(bytes)}
									</span>
								</div>
								<Bar
									percent={total ? (bytes / total) * 100 : 0}
									label={label}
								/>
							</div>
						);
					})
				) : (
					<div className={`${settingsRow} text-xs text-fg-faint`}>
						{t("settings.storage.measuring")}
					</div>
				)}
			</SettingsSection>

			<SettingsSection title={t("settings.storage.games.title")}>
				{games.length ? (
					<ul className="contents">
						{games.map(({ dir, entry, size, played }) => {
							const listed = apps.some((app) => app.id === entry.appId);
							const name = (
								<>
									{entry.appName}
									{entry.instanceName &&
										entry.instanceName !== entry.appName && (
											<span className="font-normal text-fg-subtle">
												{` · ${entry.instanceName}`}
											</span>
										)}
								</>
							);
							return (
								<li
									key={dir}
									className={`${settingsRow} flex flex-row items-center gap-4`}
								>
									<div className="flex min-w-0 grow flex-col">
										{listed ? (
											<Link
												to={`~/apps/${entry.appId}/instances/${entry.instanceId}`}
												className="self-start truncate rounded-control text-[13px] font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus/60"
											>
												{name}
											</Link>
										) : (
											<span className="truncate text-[13px] font-medium text-fg">
												{name}
											</span>
										)}
										<span
											className="truncate text-xs leading-4.5 text-fg-subtle"
											title={dir}
										>
											{dir}
										</span>
									</div>
									<div className="flex shrink-0 flex-col items-end text-xs leading-4.5 text-fg-subtle tabular-nums">
										<span>{size === undefined ? "" : bytesToSize(size)}</span>
										<span className="text-fg-faint">
											{played
												? t("library.played", { when: timeAgo(played) })
												: t("settings.storage.games.never")}
										</span>
									</div>
								</li>
							);
						})}
					</ul>
				) : (
					<div className={`${settingsRow} text-[13px] text-fg-muted`}>
						{t("settings.storage.games.empty")}
					</div>
				)}
			</SettingsSection>

			<LeftoversSection queue={downloadState} onCleaned={onCleaned} />
		</div>
	);
};

export default StorageSettings;
