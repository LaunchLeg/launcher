import {
	RiArrowDownSLine,
	RiCheckLine,
	RiLoopRightLine,
	RiRefreshLine,
} from "@remixicon/react";
import { useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { Link } from "wouter";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { useUpdates } from "#components/providers/updates.js";
import Button from "#components/ui/button.js";
import FormattedText from "#components/ui/formattedText.js";
import AppLogo from "#components/ui/logo.js";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { readSimpleText } from "#lib/core/simpleText.js";
import type { GameUpdate } from "#lib/instance/updates.js";
import { gameKey } from "#lib/launch/running.js";
import { listedChanges } from "#lib/library/news.js";
import { shownVersion } from "#lib/library/renamed.js";
import { TOOL_VERSION } from "#lib/tools/core.js";

/**
 * The installed games the registries have newer files for, with an Update
 * for each and one for all.
 */
const UpdatesSection = () => {
	const t = useTranslations();
	const format = useFormatter();
	const { refresh } = useRegistry();
	const { isRunning } = useRunning();
	const { updates, update, updateAll } = useUpdates();
	const { showError } = useErrors();
	const [checking, setChecking] = useState(false);
	const [starting, setStarting] = useState(false);
	// The update whose list of changes is open
	const [open, setOpen] = useState<string>();

	const check = async () => {
		setChecking(true);
		try {
			await refresh();
		} catch (err) {
			await showError(err, { defaultKey: "errors.registry.save_failed" });
		} finally {
			setChecking(false);
		}
	};
	const start = async (run: () => Promise<void>) => {
		setStarting(true);
		try {
			await run();
		} finally {
			setStarting(false);
		}
	};

	// "Game files, BepInEx"
	const changed = ({ appData, outdated }: GameUpdate) =>
		[
			...new Set(
				outdated.map(({ modId }) =>
					modId
						? (appData.mods?.find((mod) => mod.id === modId)?.name ?? modId)
						: t("settings.downloads.queue.game_files"),
				),
			),
		].join(", ");

	return (
		<SettingsSection
			title={t("updates.title")}
			actions={
				<>
					<Button variant="ghost" size="sm" disabled={checking} onClick={check}>
						<RiLoopRightLine className={checking ? "animate-spin" : ""} />
						{t("updates.check")}
					</Button>
					{updates.length > 1 && (
						<Button
							variant="primary"
							size="sm"
							disabled={starting}
							onClick={() => start(updateAll)}
						>
							<RiRefreshLine />
							{t("updates.all")}
						</Button>
					)}
				</>
			}
		>
			{updates.length === 0 ? (
				<div
					className={`${settingsRow} flex flex-row items-center gap-2.5 text-[13px] text-fg-muted`}
				>
					<RiCheckLine className="size-4 shrink-0 text-fg-faint" />
					{t("updates.none")}
				</div>
			) : (
				updates.map((item) => {
					const { appId, instanceId, appData, instanceData } = item;
					const playing = isRunning(appId, instanceId);
					const key = gameKey(appId, instanceId);
					const changes = listedChanges(appData, shownVersion(instanceData));
					return (
						<div
							key={key}
							className={`${settingsRow} flex flex-row flex-wrap items-center gap-x-2 gap-y-2.5`}
						>
							<Link
								to={`~/apps/${appId}/instances/${instanceId}`}
								className="flex min-w-0 flex-1 flex-row items-center gap-2.5 rounded-field outline-none focus-visible:ring-2 focus-visible:ring-focus/60"
							>
								<AppLogo
									src={appData.assets.logo}
									cover={appData.assets.card}
									name={appData.name}
									className="size-8"
								/>
								<span className="flex min-w-0 flex-col">
									<span className="truncate text-[13px] font-medium text-fg">
										{appData.name}
										<span className="font-normal text-fg-subtle">
											{" · "}
											{instanceData.name && instanceData.name !== appData.name
												? instanceData.name
												: instanceId === TOOL_VERSION
													? t("version.tool")
													: t("version.label", {
															version: shownVersion(instanceData),
														})}
										</span>
									</span>
									<span className="truncate text-xs text-fg-subtle">
										{playing ? t("updates.playing") : changed(item)}
									</span>
								</span>
							</Link>
							{changes.length > 0 && (
								<Button
									variant="ghost"
									size="sm"
									aria-expanded={open === key}
									onClick={() => setOpen(open === key ? undefined : key)}
								>
									<RiArrowDownSLine
										className={open === key ? "rotate-180" : ""}
									/>
									{t("updates.changes")}
								</Button>
							)}
							<Button
								size="sm"
								disabled={starting || playing}
								onClick={() => start(() => update(item))}
							>
								<RiRefreshLine />
								{t("version.update")}
							</Button>
							{open === key && (
								<ul className="flex max-h-60 w-full flex-col gap-2.5 overflow-y-auto pl-10.5 text-[13px] leading-5 select-text">
									{changes.map((item) => (
										<li key={`${item.date} ${item.title}`}>
											<span className="font-medium text-fg">{item.title}</span>
											<span className="text-fg-subtle tabular-nums">
												{` · ${item.version} · `}
												{format.dateTime(new Date(`${item.date}T00:00`), {
													dateStyle: "medium",
												})}
											</span>
											{item.text && (
												<FormattedText blocks={readSimpleText(item.text)} />
											)}
										</li>
									))}
								</ul>
							)}
						</div>
					);
				})
			)}
		</SettingsSection>
	);
};

export default UpdatesSection;
