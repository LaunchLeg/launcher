import {
	RiDownloadLine,
	RiErrorWarningLine,
	RiRepeatLine,
} from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import GamesFolderHint from "#components/settings/gamesFolder.js";
import Button from "#components/ui/button.js";
import Choices from "#components/ui/choices.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";
import { PathField } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import {
	SettingField,
	SettingRow,
	settingsCard,
} from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import Switch from "#components/ui/switch.js";
import { bytesToSize, type DiskSpace } from "#lib/core/utils.js";
import { hostOs, OS_NAMES } from "#lib/instance/variants.js";
import {
	type ShortcutPlace,
	shortcutPlaceLabel,
	useShortcutPlaces,
} from "#lib/system/shortcuts.js";
import type { OfferedChoice, Picks } from "#lib/tasks/resolve.js";
import type { Os, ToolDetails } from "#schema/registry.js";

interface DownloadDialogProps {
	// The game and version, under the title
	game: string;
	// Picking the registry, when several have the game (see registryPicker)
	registryChoice?: ReactNode;
	// The copy Steam has of it, to use in place of a download
	steam?: ReactNode;
	// Variants this machine can use, preferred first, and the one picked
	variants: Os[];
	variant: Os | undefined;
	onVariantChange: (os: Os) => void;
	// The instance's choices for the variant, such as where its files come
	// from, and the options picked
	choices: OfferedChoice[];
	picks: Picks;
	onChoiceChange: (choiceId: string, optionId: string) => void;
	instanceDir: string | undefined;
	onInstanceDirChange: (dir: string) => void;
	// The tool whose games folder it has to be in: no other can be picked
	folderTool: ToolDetails | undefined;
	// The instance's patches run scripts
	installRunsScripts: boolean;
	// What the download takes, as far as it is known (see the instance page)
	manifestReady: boolean;
	probesDone: boolean;
	// Free space, with what removing the replaced versions frees on the disk
	// null when it can't be read
	diskSpace: DiskSpace | null | undefined;
	freedBytes: number;
	// The installed versions removed first (an app with singleInstance)
	replacing: { name: string; folder: string }[];
	// The files the game keeps go along to the new version
	carriesKept: boolean;
	downloadBytes: number;
	diskBytes: number;
	sizeUnknown: boolean;
	diskUnknown: boolean;
	diskEstimated: boolean;
	notEnoughSpace: boolean;
	// The library is still loading
	loading: boolean;
	// Picking the mods the game needs, when it needs one (see the page)
	requiredMods?: ReactNode;
	// The tool the game opens in, when there is a choice or it is missing
	tool?: ReactNode;
	// The updates and DLC to install along with it, when it has some
	addons?: ReactNode;
	// The versions and sources of the mods installed along with it, when
	// there is a choice
	modOptions?: ReactNode;
	// Where shortcuts go once it is installed
	shortcuts: readonly ShortcutPlace[];
	onShortcutsChange: (places: ShortcutPlace[]) => void;
	onDownload: () => void;
}

/** A titled part of the dialog. */
const Section = ({
	title,
	children,
}: {
	title: ReactNode;
	children: ReactNode;
}) => (
	<section className="flex flex-col gap-2">
		<h3 className="type-label px-0.5 text-[13px] text-fg-subtle">{title}</h3>
		{children}
	</section>
);

/**
 * Where to download an instance, which variant, where from, and how much it
 * takes.
 */
const DownloadDialog = ({
	game,
	registryChoice,
	steam,
	variants,
	variant,
	onVariantChange,
	choices,
	picks,
	onChoiceChange,
	instanceDir,
	onInstanceDirChange,
	folderTool,
	installRunsScripts,
	manifestReady,
	probesDone,
	diskSpace,
	freedBytes,
	replacing,
	carriesKept,
	downloadBytes,
	diskBytes,
	sizeUnknown,
	diskUnknown,
	diskEstimated,
	notEnoughSpace,
	loading,
	requiredMods,
	tool,
	addons,
	modOptions,
	shortcuts,
	onShortcutsChange,
	onDownload,
}: DownloadDialogProps) => {
	const t = useTranslations();
	const shortcutPlaces = useShortcutPlaces();
	const variantLabel = (os: Os) =>
		os === hostOs()
			? t("version.variant.native", { os: OS_NAMES[os] })
			: t("version.variant.proton");
	// A total that can be higher reads "1.2 GB+"
	const sizeValue = (bytes: number, more: boolean) =>
		more && bytes <= 0
			? t("version.download.size.unknown")
			: `${bytesToSize(bytes)}${more ? "+" : ""}`;

	const showVariant = variants.length > 1;
	const offeredChoices = choices.filter((choice) => choice.options.length > 1);
	const hasVersion =
		!!registryChoice || showVariant || offeredChoices.length > 0;
	const hasContent = !!(requiredMods || tool || addons || modOptions);
	// Nothing at all is known: said once, not in every figure
	const noSizes =
		sizeUnknown && diskUnknown && downloadBytes <= 0 && diskBytes <= 0;
	const free = {
		label: t("version.download.size.free"),
		value: diskSpace ? bytesToSize(diskSpace.availableBytes) : "",
		hint: freedBytes
			? t("version.download.size.freed", { size: bytesToSize(freedBytes) })
			: undefined,
		short: notEnoughSpace,
	};
	const sizes = [
		{
			label: t("version.download.size.download"),
			value: sizeValue(downloadBytes, sizeUnknown),
			hint: sizeUnknown ? t("version.download.size.more_unknown") : undefined,
			short: false,
		},
		{
			label: t("version.download.size.disk"),
			value: sizeValue(diskBytes, diskUnknown || diskEstimated),
			hint: diskEstimated
				? t("version.download.size.more_unpacked")
				: diskUnknown
					? t("version.download.size.more_unknown")
					: undefined,
			short: false,
		},
		free,
	];
	const sized = !loading && manifestReady && probesDone && !!diskSpace;

	return (
		<Dialog
			id="download-dialog"
			width="2xl"
			title={t("version.download.header")}
			description={game}
		>
			{steam}
			{hasVersion && (
				<Section title={t("version.download.sections.version")}>
					{registryChoice}
					{showVariant && (
						<div className={settingsCard}>
							<SettingRow
								label={t("version.variant.label")}
								hint={t("version.variant.hint")}
								htmlFor="download-variant"
							>
								<Select
									id="download-variant"
									className="w-52"
									value={variant}
									options={variants.map((os) => ({
										value: os,
										label: variantLabel(os),
									}))}
									onChange={onVariantChange}
								/>
							</SettingRow>
						</div>
					)}
					{offeredChoices.map((choice) => (
						<Choices
							key={choice.id}
							legend={choice.name}
							value={picks[choice.id]}
							options={choice.options.map(({ id, name, description }) => ({
								value: id,
								label: name,
								hint: description,
							}))}
							onChange={(id) => onChoiceChange(choice.id, id)}
						/>
					))}
				</Section>
			)}
			{hasContent && (
				<Section title={t("version.download.sections.content")}>
					{requiredMods}
					{tool}
					{addons}
					{modOptions}
				</Section>
			)}
			<Section title={t("version.download.sections.location")}>
				<div className={settingsCard}>
					<SettingField
						label={t("version.download.directory.label")}
						hint={
							folderTool && (
								<GamesFolderHint
									tool={folderTool}
									onLeave={() => closeDialog("download-dialog")}
								/>
							)
						}
						htmlFor="download-folder"
					>
						<PathField
							id="download-folder"
							value={instanceDir ?? ""}
							onPick={
								folderTool
									? undefined
									: async () => {
											const newDir = await open({
												title: t("version.download.directory.modal"),
												directory: true,
												defaultPath: instanceDir,
												recursive: true,
											});
											if (!newDir || newDir === instanceDir) return;
											onInstanceDirChange(newDir);
										}
							}
						/>
					</SettingField>
					{shortcutPlaces.length > 0 && (
						<SettingRow
							label={t("version.download.shortcuts")}
							hint={t("version.download.shortcuts_hint")}
						>
							<div className="flex flex-row flex-wrap items-center justify-end gap-x-4 gap-y-1.5">
								{shortcutPlaces.map((place) => (
									<label
										key={place}
										htmlFor={`shortcut-${place}`}
										className="flex cursor-pointer flex-row items-center gap-2 text-[13px] text-fg"
									>
										<Switch
											id={`shortcut-${place}`}
											checked={shortcuts.includes(place)}
											onCheckedChange={(on) =>
												onShortcutsChange(
													shortcutPlaces.filter((other) =>
														other === place ? on : shortcuts.includes(other),
													),
												)
											}
										/>
										{shortcutPlaceLabel(t, place)}
									</label>
								))}
							</div>
						</SettingRow>
					)}
				</div>
			</Section>
			{installRunsScripts && (
				<div className="flex flex-row gap-2.5 rounded-field border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px] leading-5 text-fg">
					<RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning" />
					<span>{t("version.download.scripts")}</span>
				</div>
			)}
			{replacing.length > 0 && (
				<div className="flex flex-row gap-2.5 rounded-field border border-danger-500/40 bg-danger-500/10 px-3 py-2.5 text-[13px] leading-5 text-fg">
					<RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-danger-fg" />
					<span className="flex min-w-0 flex-col gap-1">
						{replacing.map(({ name, folder }) => (
							<span key={folder}>
								{t("version.download.replace.warning", { version: name })}{" "}
								<span className="font-mono text-xs break-all text-fg-muted">
									{folder}
								</span>
							</span>
						))}
						<span className="text-fg-muted">
							{carriesKept
								? t("version.download.replace.kept")
								: t("version.download.replace.nothing_kept")}
						</span>
					</span>
				</div>
			)}
			{/* Stays in view while a long list of mods scrolls under it */}
			<div className="sticky -bottom-4 z-10 -mx-4 -mb-4 flex flex-row items-center justify-between gap-4 border-t border-line bg-surface px-4 py-3">
				{diskSpace === null ? (
					<span className="text-xs leading-4.5 text-danger-fg">
						{t("version.download.space.unreadable")}
					</span>
				) : sized ? (
					<div className="flex min-w-0 flex-col gap-0.5">
						<dl className="flex min-w-0 flex-row gap-5 tabular-nums">
							{(noSizes ? [free] : sizes).map(
								({ label, value, hint, short }) => (
									<div key={label} className="flex min-w-0 flex-col">
										<dt className="text-[11px] leading-4 text-fg-faint">
											{label}
										</dt>
										<dd
											title={hint}
											className={`text-sm leading-5 font-medium ${short ? "text-danger-fg" : "text-fg"} ${hint ? "cursor-help" : ""}`}
										>
											{value}
										</dd>
									</div>
								),
							)}
						</dl>
						{noSizes && (
							<span className="text-xs leading-4.5 text-fg-subtle">
								{t("version.download.size.not_given")}
							</span>
						)}
						{notEnoughSpace && (
							<span className="text-xs leading-4.5 text-danger-fg">
								{t("version.download.space.short")}
							</span>
						)}
					</div>
				) : (
					<div className="flex flex-row items-center gap-2 text-xs text-fg-subtle">
						<Spinner className="size-3 fill-spinner text-spinner-track" />
						{loading
							? t("version.download.waiting.library")
							: t("version.download.space.calculating")}
					</div>
				)}
				<Button
					variant="primary"
					size="md"
					className="shrink-0"
					disabled={
						loading ||
						!variant ||
						!manifestReady ||
						!diskSpace ||
						notEnoughSpace
					}
					onClick={onDownload}
				>
					{replacing.length ? <RiRepeatLine /> : <RiDownloadLine />}
					{replacing.length
						? t("version.download.replace.button")
						: t("version.download.button")}
				</Button>
			</div>
		</Dialog>
	);
};

export default DownloadDialog;
