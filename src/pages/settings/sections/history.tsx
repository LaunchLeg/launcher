import {
	RiCheckLine,
	RiCloseLine,
	RiErrorWarningLine,
	RiHistoryLine,
} from "@remixicon/react";
import { useFormatter, useTranslations } from "use-intl";
import { useTimeAgo } from "#components/shell/games.js";
import Button from "#components/ui/button.js";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { errorMessage } from "#lib/core/i18n.js";
import { bytesToSize } from "#lib/core/utils.js";
import { clearHistory, useDownloadHistory } from "#lib/download/history.js";
import type { HistoryEntry } from "#schema/queue.js";

const ICONS = {
	done: RiCheckLine,
	failed: RiErrorWarningLine,
	cancelled: RiCloseLine,
};

/** What went through the queue lately, how it ended and why it failed. */
const HistorySection = () => {
	const t = useTranslations();
	const format = useFormatter();
	const timeAgo = useTimeAgo();
	const { showError } = useErrors();
	const entries = useDownloadHistory();

	// "Game files, BepInEx"
	const what = ({ kind, mods }: HistoryEntry) =>
		kind === "move" || kind === "copy"
			? t(`settings.downloads.history.${kind}`)
			: [
					...(kind === "files"
						? [t("settings.downloads.queue.game_files")]
						: []),
					...mods,
				].join(", ");

	return (
		<SettingsSection
			title={t("settings.downloads.history.title")}
			actions={
				entries.length > 0 && (
					<Button
						variant="ghost"
						size="sm"
						onClick={() => clearHistory().catch((err) => showError(err))}
					>
						{t("settings.downloads.history.clear")}
					</Button>
				)
			}
		>
			{entries.length === 0 ? (
				<div
					className={`${settingsRow} flex flex-row items-center gap-2.5 text-[13px] text-fg-muted`}
				>
					<RiHistoryLine className="size-4 shrink-0 text-fg-faint" />
					{t("settings.downloads.history.empty")}
				</div>
			) : (
				<ul className="contents">
					{entries.map((entry, index) => {
						const Icon = ICONS[entry.outcome];
						const at = new Date(entry.at);
						return (
							<li
								// Two may end at once
								// biome-ignore lint/suspicious/noArrayIndexKey: the rows keep nothing of their own
								key={`${entry.at} ${index}`}
								className={`${settingsRow} flex flex-row items-start gap-2.5`}
							>
								<Icon
									className={`mt-0.5 size-4 shrink-0 ${entry.outcome === "failed" ? "text-danger-fg" : "text-fg-faint"}`}
								/>
								<div className="flex min-w-0 grow flex-col">
									<span className="truncate text-[13px] font-medium text-fg">
										{entry.game}
										{entry.instance && entry.instance !== entry.game && (
											<span className="font-normal text-fg-subtle">
												{` · ${entry.instance}`}
											</span>
										)}
									</span>
									<span className="text-xs leading-4.5 wrap-anywhere text-fg-subtle">
										{what(entry)}
									</span>
									{entry.error && (
										<span className="text-xs leading-4.5 wrap-anywhere text-danger-fg">
											{errorMessage(t, entry.error.key, {
												game: entry.game,
												...entry.error.params,
											})}
										</span>
									)}
								</div>
								<div className="flex shrink-0 flex-col items-end text-xs leading-4.5 text-fg-subtle tabular-nums">
									<span>
										{[
											t(`settings.downloads.history.${entry.outcome}`),
											entry.bytes > 0 && bytesToSize(entry.bytes),
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
									<time
										dateTime={entry.at}
										title={format.dateTime(at, {
											dateStyle: "medium",
											timeStyle: "short",
										})}
										className="text-fg-faint"
									>
										{timeAgo(at.getTime())}
									</time>
								</div>
							</li>
						);
					})}
				</ul>
			)}
		</SettingsSection>
	);
};

export default HistorySection;
