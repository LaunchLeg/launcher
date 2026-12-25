import { useTranslations } from "use-intl";
import ProgressFill from "#components/ui/progressFill.js";
import Switch from "#components/ui/switch.js";
import {
	type ModProps,
	type OpenDetails,
	SettingsButton,
	StatusLine,
	VersionSelect,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/controls.js";

/** A mod outside an exclusive group: a tile with its switch. */
const ModTile = ({ mod, view, onOpen }: ModProps & { onOpen: OpenDetails }) => {
	const t = useTranslations();
	const status = view.statusOf(mod);
	return (
		<div
			className={`group relative flex min-h-24 flex-col gap-1 overflow-hidden rounded-card border bg-surface px-3 pt-2.5 pb-2 transition-colors duration-150 ease-out-quint ${
				view.changed(mod)
					? "border-accent-400/60"
					: "border-line hover:border-line-strong"
			}`}
		>
			{/* The whole tile opens the details; the controls sit above it */}
			<button
				type="button"
				aria-label={t("settings.mods.details", { name: mod.name })}
				onClick={() => onOpen(mod)}
				className="absolute inset-0 cursor-pointer rounded-card outline-none focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-inset"
			/>
			<div className="pointer-events-none flex flex-row items-start justify-between gap-3">
				<span className="truncate text-[13px] leading-5 font-medium text-fg">
					{mod.name}
				</span>
				<span className="pointer-events-auto relative flex h-5 flex-row items-center gap-1">
					<SettingsButton mod={mod} view={view} onOpen={onOpen} />
					<Switch
						aria-label={t("settings.mods.toggle", { name: mod.name })}
						checked={view.wanted(mod)}
						disabled={view.frozen || view.switchLocked(mod)}
						onCheckedChange={(on) => view.setWanted(mod, on)}
					/>
				</span>
			</div>
			{mod.description && (
				<p className="pointer-events-none line-clamp-2 text-xs leading-4.5 text-fg-subtle">
					{mod.description}
				</p>
			)}
			<div className="pointer-events-none mt-auto flex min-h-7 flex-row items-center justify-between gap-2 pt-1 text-[11px] leading-4">
				<StatusLine mod={mod} view={view} status={status} />
				<VersionSelect mod={mod} view={view} />
			</div>
			{status?.state === "downloading" && (
				<div className="absolute inset-x-0 bottom-0 h-0.5 bg-tint-strong">
					<ProgressFill
						className="h-full bg-progress"
						percent={status.percent}
						busy={!!status.phase}
					/>
				</div>
			)}
		</div>
	);
};

export default ModTile;
