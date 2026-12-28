import {
	RiErrorWarningLine,
	RiForbidLine,
	RiSettings4Line,
	RiTimeLine,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import Spinner from "#components/ui/spinner.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import { choiceKey, versionKey } from "#lib/mods/draft.js";
import {
	isSupportedMod,
	offeredVersions,
	settingsFor,
} from "#lib/mods/parts.js";
import type { DetailsTab } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/details.js";
import {
	type ModStatus,
	type ModsView,
	modNames,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/view.js";
import type { ModDetails } from "#schema/registry.js";

/* What a mod's tile and its row in a group share. */

/** One mod, as the screen shows it. */
interface ModProps {
	mod: ModDetails;
	view: ModsView;
}

/** Opens a mod's details, at a tab. */
type OpenDetails = (mod: ModDetails, tab?: DetailsTab) => void;

/**
 * A compact picker of the mod's version, right on its tile or row: a version
 * a mod that is on rules out shows, but can't be picked.
 */
const VersionSelect = ({ mod, view }: ModProps) => {
	const t = useTranslations();
	const versions = view.versionChoices(mod);
	if (!versions.length) return null;
	const shown = view.shownVersion(mod);
	return (
		<Select
			size="sm"
			className="pointer-events-auto w-32 shrink-0"
			aria-label={t("settings.mods.version.label", { name: mod.name })}
			value={shown}
			disabled={view.frozen}
			options={versions.map((v) => {
				const blockers = v.id === shown ? [] : view.versionBlockers(mod, v.id);
				return {
					value: v.id,
					label: v.name,
					description: blockers.length
						? t("settings.mods.version.blocked", { names: modNames(blockers) })
						: v.description,
					disabled: blockers.length > 0,
				};
			})}
			onChange={(id) => view.setVersion(mod, id)}
		/>
	);
};

/** A button opening a mod's settings, when it has any. */
const SettingsButton = ({
	mod,
	view,
	onOpen,
}: ModProps & { onOpen: OpenDetails }) => {
	const t = useTranslations();
	return view.variant && settingsFor(mod, view.variant).length ? (
		<Button
			variant="ghost"
			size="icon"
			className="pointer-events-auto relative size-7"
			aria-label={t("settings.mods.setting.open", { name: mod.name })}
			onClick={() => onOpen(mod, "settings")}
		>
			<RiSettings4Line />
		</Button>
	) : null;
};

/** When a mod that is in use is downloaded, and what is picked for it. */
const ModFacts = ({ mod, view }: ModProps) => {
	const t = useTranslations();
	const { variant, draft } = view;
	// Several versions have their picker instead
	const version =
		variant && !view.versionChoices(mod).length
			? offeredVersions(mod, variant).find(
					(v) => v.id === view.shownVersion(mod),
				)
			: undefined;
	const shown = view.shownChoices(mod);
	const options = shown.offered.flatMap((choice) => {
		const option =
			choice.options.length > 1
				? choice.options.find((o) => o.id === shown.picks[choice.id])
				: undefined;
		return option ? [{ choice: choice.id, name: option.name }] : [];
	});
	const overlap = view.overlapText(mod.id);
	return (
		<span className="flex min-w-0 flex-row gap-x-3 text-fg-faint *:truncate">
			<span>{t(`settings.mods.stage.${mod.when}.label`)}</span>
			{version && (
				<span
					className={
						draft.isPending(versionKey(mod.id)) ? "text-highlight" : ""
					}
				>
					{version.name}
				</span>
			)}
			{options.map(({ choice, name }) => (
				<span
					key={choice}
					className={
						draft.isPending(choiceKey(mod.id, choice)) ? "text-highlight" : ""
					}
				>
					{name}
				</span>
			))}
			{mod.default && <span>{t("settings.mods.default.label")}</span>}
			{overlap && (
				<span className="truncate text-fg-subtle" title={overlap}>
					{overlap}
				</span>
			)}
			{view.settingsPending(mod) && (
				<span className="text-highlight">
					{t("settings.mods.setting.changed")}
				</span>
			)}
		</span>
	);
};

/**
 * Under the name: the download in progress, the unapplied change, why it
 * can't be used, or when the files are fetched.
 */
const StatusLine = ({
	mod,
	view,
	status,
}: ModProps & { status: ModStatus }) => {
	const t = useTranslations();
	if (status?.state === "queued")
		return (
			<span className="flex flex-row items-center gap-1.5 text-fg-subtle">
				<RiTimeLine className="size-3.5 text-fg-faint" />
				{t("settings.mods.queued")}
			</span>
		);
	if (status?.state === "downloading")
		return (
			<span className="flex flex-row items-center gap-1.5 text-highlight tabular-nums">
				<Spinner className="size-3 fill-spinner text-spinner-track" />
				{t(
					status.phase ? PHASE_KEYS[status.phase] : "settings.mods.downloading",
				)}
				{status.percent !== undefined && <span>{status.percent}%</span>}
			</span>
		);
	if (!isSupportedMod(mod))
		return (
			<span className="flex min-w-0 flex-row items-center gap-1.5 text-warning">
				<RiErrorWarningLine className="size-3.5 shrink-0" />
				<span className="truncate">{t("settings.mods.unsupported")}</span>
			</span>
		);
	if (view.switchPending(mod))
		return (
			<span className="text-highlight">
				{view.wanted(mod)
					? t("settings.mods.pending_on")
					: t("settings.mods.pending_off")}
			</span>
		);
	const unused = view.unusedReason(mod);
	if (unused)
		return (
			<span className="flex min-w-0 flex-row items-center gap-1.5 text-warning">
				<RiErrorWarningLine className="size-3.5 shrink-0" />
				<span className="truncate">{unused}</span>
			</span>
		);
	const blockers = view.blockersOf(mod);
	if (blockers.length)
		return (
			<span className="flex min-w-0 flex-row items-center gap-1.5 text-fg-subtle">
				<RiForbidLine className="size-3.5 shrink-0 text-fg-faint" />
				<span className="truncate">
					{t("settings.mods.blocked", { names: modNames(blockers) })}
				</span>
			</span>
		);
	return <ModFacts mod={mod} view={view} />;
};

export type { ModProps, OpenDetails };
export { SettingsButton, StatusLine, VersionSelect };
