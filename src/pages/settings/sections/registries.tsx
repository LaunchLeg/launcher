import {
	RiAddLine,
	RiCheckLine,
	RiCloseLine,
	RiDeleteBinLine,
	RiRefreshLine,
} from "@remixicon/react";
import { type ReactNode, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import AddRegistryDialog from "#components/dialogs/addRegistry.js";
import { useLibrary } from "#components/providers/library.js";
import {
	isBuiltinRegistry,
	useRegistry,
} from "#components/providers/registry.js";
import AuthorPanel from "#components/settings/authorPanel.js";
import RegistryCount from "#components/settings/registryCount.js";
import SkippedEntries from "#components/settings/skippedEntries.js";
import { useTimeAgo } from "#components/shell/games.js";
import { NoticeBox } from "#components/shell/notices.js";
import Button from "#components/ui/button.js";
import { openDialog } from "#components/ui/dialog.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { currentNotices } from "#lib/library/notices.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";

/** A registry in the list, with a button that asks before it is removed. */
const RegistryRow = ({
	children,
	confirm,
	onRemove,
}: {
	children: ReactNode;
	// What removing it means
	confirm: string;
	// Without it the registry can't be removed
	onRemove?: () => Promise<void>;
}) => {
	const t = useTranslations();
	const [asking, setAsking] = useState(false);
	return (
		<div className="flex flex-col gap-2 px-3 py-2">
			<div className="flex flex-row items-center justify-between gap-6">
				<div className="flex min-w-0 flex-col gap-0.5">{children}</div>
				{onRemove && !asking && (
					<Button
						variant="destructive"
						size="icon"
						className="shrink-0"
						title={t("settings.launcher.registry.remove")}
						aria-label={t("settings.launcher.registry.remove")}
						onClick={() => setAsking(true)}
					>
						<RiDeleteBinLine />
					</Button>
				)}
			</div>
			{onRemove && asking && (
				<div className="flex flex-row items-center justify-between gap-4">
					<span className="min-w-0 text-[13px] leading-5 text-danger-fg">
						{confirm}
					</span>
					<div className="flex shrink-0 flex-row items-center gap-1.5">
						<Button
							variant="danger"
							size="sm"
							onClick={() => {
								setAsking(false);
								onRemove();
							}}
						>
							<RiCheckLine />
							{t("common.confirm")}
						</Button>
						<Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
							<RiCloseLine />
							{t("common.cancel")}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
};

/** The registries games come from: adding, refreshing and removing them. */
const RegistriesSection = ({ draft }: { draft: LauncherDraft }) => {
	const {
		registries,
		failures,
		unreachable,
		refreshed,
		unreadable,
		shadowed,
		remove,
		refresh,
	} = useRegistry();
	const { entries } = useLibrary();
	const t = useTranslations();
	const language = useLocale();
	const timeAgo = useTimeAgo();
	const { errorText, showError } = useErrors();
	const [refreshing, setRefreshing] = useState(false);

	const handleRefresh = async () => {
		setRefreshing(true);
		try {
			await refresh();
		} catch (err) {
			await showError(err, { defaultKey: "errors.registry.save_failed" });
		} finally {
			setRefreshing(false);
		}
	};

	// "" is the brand's interval; the others are minutes
	const registryRefreshOptions: { value: string; label: string }[] = [
		{
			value: "",
			label: t("settings.launcher.registry_refresh.options.default", {
				minutes: BRAND.registryRefreshMinutes,
			}),
		},
		{
			value: "30",
			label: t("settings.launcher.registry_refresh.options.minutes", {
				minutes: 30,
			}),
		},
		...[1, 6].map((hours) => ({
			value: String(hours * 60),
			label: t("settings.launcher.registry_refresh.options.hours", { hours }),
		})),
		{
			value: "0",
			label: t("settings.launcher.registry_refresh.options.startup"),
		},
	];

	const handleRemove = async (id: string) => {
		await remove(id).catch((err) =>
			showError(err, { defaultKey: "errors.registry.remove_failed" }),
		);
	};
	// The installed games only this registry lists: they lose their pages
	const lostGames = (registry: (typeof registries)[number]) => [
		...new Set(
			entries
				.filter(
					(entry) =>
						registry.apps.some((app) => app.id === entry.appId) &&
						!registries.some(
							(other) =>
								other.id !== registry.id &&
								other.apps.some((app) => app.id === entry.appId),
						),
				)
				.map((entry) => entry.appName),
		),
	];

	// The player of a launcher with only its own can do nothing with it: it
	// shows when something is up
	const shown = BRAND.customRegistries
		? registries
		: registries.filter(
				({ id, notices, skipped }) =>
					failures[id] ||
					unreachable.has(id) ||
					skipped?.length ||
					currentNotices(notices).length,
			);

	return (
		<>
			{/* A brand may allow only its own registry (BRAND_CUSTOM_REGISTRIES) */}
			{BRAND.customRegistries && <AddRegistryDialog id="registry-dialog" />}

			<SettingsSection
				title={t("settings.launcher.registry.header")}
				actions={
					<>
						<Button
							variant="ghost"
							size="icon"
							title={t("settings.launcher.registry.refresh")}
							aria-label={t("settings.launcher.registry.refresh")}
							disabled={refreshing}
							onClick={handleRefresh}
						>
							{refreshing ? (
								<Spinner className="size-4 fill-spinner text-spinner-track" />
							) : (
								<RiRefreshLine />
							)}
						</Button>
						{BRAND.customRegistries && (
							<Button
								variant="secondary"
								size="sm"
								onClick={() => {
									openDialog("registry-dialog");
								}}
							>
								<RiAddLine className="size-4" />
								{t("settings.launcher.registry.add.button")}
							</Button>
						)}
					</>
				}
			>
				<SettingRow
					label={t("settings.launcher.registry_refresh.label")}
					hint={t("settings.launcher.registry_refresh.hint")}
					htmlFor="launcher-registry-refresh"
				>
					<Select
						id="launcher-registry-refresh"
						className="w-48"
						value={draft.value("registryRefresh")}
						options={registryRefreshOptions}
						onChange={(minutes) => draft.set("registryRefresh", minutes)}
					/>
				</SettingRow>
				{registries.length === 0 && unreadable.length === 0 && (
					<div className="px-3 py-2 text-[13px] text-fg-subtle">
						{t("settings.launcher.registry.empty")}
					</div>
				)}
				{shown.map((registry) => {
					const lost = lostGames(registry);
					const source = registry.path ?? registry.url;
					const failure = failures[registry.id];
					const offline = unreachable.has(registry.id);
					const at = refreshed[registry.id];
					return (
						<RegistryRow
							key={registry.id}
							confirm={
								lost.length
									? t("settings.launcher.registry.remove_confirm_games", {
											games: lost.join(", "),
										})
									: t("settings.launcher.registry.remove_confirm")
							}
							onRemove={
								isBuiltinRegistry(registry)
									? undefined
									: () => handleRemove(registry.id)
							}
						>
							<span className="text-[13px] text-fg">{registry.name}</span>
							{registry.description && (
								<span
									className="truncate text-xs leading-4.5 text-fg-subtle"
									title={registry.description}
								>
									{registry.description}
								</span>
							)}
							{/* Those dismissed elsewhere too */}
							{currentNotices(registry.notices).map((notice) => (
								<NoticeBox key={notice.text} notice={notice} />
							))}
							<span className="flex min-w-0 flex-row gap-x-3 text-xs leading-4.5 text-fg-faint">
								<span className="shrink-0">
									<RegistryCount registry={registry} />
								</span>
								{at !== undefined && !failure && !offline && (
									<span className="shrink-0">
										{t("settings.launcher.registry.refreshed", {
											when: timeAgo(at),
										})}
									</span>
								)}
								{isBuiltinRegistry(registry) ? (
									<span className="shrink-0">
										{t("settings.launcher.registry.builtin")}
									</span>
								) : (
									source && (
										<span
											className="truncate font-mono text-[11px]"
											title={source}
										>
											{source}
										</span>
									)
								)}
							</span>
							{shadowed[registry.id]?.length > 0 && (
								<span className="line-clamp-2 text-xs leading-4.5 text-warning">
									{t("settings.launcher.registry.shadowed", {
										games: shadowed[registry.id].join(", "),
									})}
								</span>
							)}
							<SkippedEntries registry={registry} />
							{failure ? (
								<span className="text-xs leading-4.5 wrap-anywhere text-danger-fg">
									{errorText(failure)}
								</span>
							) : (
								offline && (
									<span className="text-xs leading-4.5 text-warning">
										{t("settings.launcher.registry.unreachable")}
									</span>
								)
							)}
							{registry.path && <AuthorPanel registryId={registry.id} />}
							{at !== undefined && (failure || offline) && (
								<span className="text-xs leading-4.5 text-fg-subtle">
									{t("settings.launcher.registry.saved_copy", {
										date: new Intl.DateTimeFormat(language, {
											dateStyle: "medium",
											timeStyle: "short",
										}).format(at),
									})}
								</span>
							)}
						</RegistryRow>
					);
				})}
				{unreadable.map((id) => (
					<RegistryRow
						key={id}
						confirm={t("settings.launcher.registry.remove_confirm")}
						onRemove={() => handleRemove(id)}
					>
						<span className="text-[13px] text-fg">{id}</span>
						<span className="text-xs leading-4.5 text-danger-fg">
							{t("errors.registry.unreadable")}
						</span>
					</RegistryRow>
				))}
			</SettingsSection>
		</>
	);
};

export default RegistriesSection;
