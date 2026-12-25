import { RiSearchLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import Switch from "#components/ui/switch.js";
import { bytesToSize } from "#lib/core/utils.js";
import { matchesQuery } from "#lib/library/search.js";
import { addonName } from "#lib/mods/addons.js";
import {
	type ModOption,
	ModOptionFields,
	type ModOptionHandlers,
} from "#pages/apps/[appId]/instances/[instanceId]/components/download/sources.js";
import { type ModDetails, type ModKind, modKind } from "#schema/registry.js";

interface AddonPickerProps extends ModOptionHandlers {
	// The game's name, left out of theirs
	game: string;
	// The updates and DLC offered, in registry order
	addons: ModDetails[];
	isOn: (mod: ModDetails) => boolean;
	onToggle: (mod: ModDetails, on: boolean) => void;
	onToggleAll: (mods: ModDetails[], on: boolean) => void;
	// The versions and sources to pick of one that is on, if there are any
	optionOf: (mod: ModDetails) => ModOption | undefined;
	// The version it installs at, for one with versions
	versionName: (mod: ModDetails) => string | undefined;
	// What it downloads, once known
	sizeOf: (mod: ModDetails) => number | undefined;
	// The names of what it can't be checked with, if anything
	blockedBy: (mod: ModDetails) => string | undefined;
}

const KINDS: ModKind[] = ["update", "dlc"];

// A list with more than this scrolls on its own, in shorter rows (two next to
// each other in a wide window), with a search and buttons for all of it
const LONG_LIST = 6;

/** The updates or the DLC, each with its switch. */
const AddonList = ({
	kind,
	game,
	addons,
	isOn,
	onToggle,
	onToggleAll,
	optionOf,
	onVersion,
	onPick,
	versionName,
	sizeOf,
	blockedBy,
}: AddonPickerProps & { kind: ModKind }) => {
	const t = useTranslations();
	const [query, setQuery] = useState("");
	const long = addons.length > LONG_LIST;
	const rows = (
		long ? addons.filter((mod) => matchesQuery(mod.name, query)) : addons
	).map((mod) => {
		const checked = isOn(mod);
		return { mod, checked, blocked: checked ? undefined : blockedBy(mod) };
	});
	// The buttons act on what the search shows
	const toggleAll = (on: boolean) =>
		onToggleAll(
			rows.map(({ mod }) => mod),
			on,
		);

	return (
		<fieldset className="flex min-w-0 flex-col gap-1.5">
			<legend className="mb-1.5 flex w-full flex-row items-baseline justify-between gap-4 px-0.5 text-[13px] text-fg-muted">
				{t(`settings.mods.kind.${kind}`)}
				{long && (
					<span className="text-xs text-fg-faint tabular-nums">
						{t("version.download.addons.selected", {
							on: addons.filter(isOn).length,
							total: addons.length,
						})}
					</span>
				)}
			</legend>
			{long && (
				<div className="flex flex-row items-center gap-1.5">
					<TextInput
						className="min-w-0 grow"
						icon={<RiSearchLine />}
						placeholder={t("version.download.addons.search")}
						aria-label={t("version.download.addons.search")}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
					/>
					<Button
						disabled={!rows.some((row) => !row.checked && !row.blocked)}
						onClick={() => toggleAll(true)}
					>
						{t("version.download.addons.all")}
					</Button>
					<Button
						variant="ghost"
						disabled={!rows.some((row) => row.checked)}
						onClick={() => toggleAll(false)}
					>
						{t("version.download.addons.clear")}
					</Button>
				</div>
			)}
			<div
				className={`grid content-start rounded-card border border-line bg-surface ${long ? "h-[clamp(13.5rem,100dvh-50rem,32rem)] overflow-y-auto lg:grid-cols-2" : "overflow-hidden"}`}
			>
				{rows.map(({ mod, checked, blocked }) => {
					const option = checked ? optionOf(mod) : undefined;
					// Its versions are listed under it when there are several
					const version = option?.versions.length
						? undefined
						: versionName(mod);
					const size = checked ? sizeOf(mod) : undefined;
					const id = `addon-${mod.id}`;
					return (
						<div
							key={mod.id}
							className={`min-w-0 border-line not-first:border-t ${long ? "lg:odd:border-r lg:nth-2:border-t-0" : ""}`}
						>
							<label
								htmlFor={id}
								className={`flex flex-row items-center gap-3 px-3 transition-colors duration-150 ease-out-quint ${long ? "py-2" : "py-2.5"} ${blocked ? "cursor-not-allowed" : "cursor-pointer hover:bg-raised"}`}
							>
								<span className="flex min-w-0 grow flex-col gap-0.5">
									<span
										className={
											long
												? "flex min-w-0 flex-row items-baseline gap-2"
												: "contents"
										}
									>
										<span
											title={long ? mod.name : undefined}
											className={`text-[13px] text-fg ${long ? "truncate" : ""}`}
										>
											{addonName(mod.name, game)}
											{version && (
												<span className="text-fg-subtle"> · {version}</span>
											)}
										</span>
										{mod.description && (
											<span
												title={long ? mod.description : undefined}
												className={`text-xs leading-4.5 text-fg-subtle ${long ? "min-w-0 shrink-[3] truncate" : ""}`}
											>
												{mod.description}
											</span>
										)}
									</span>
									{blocked && (
										<span className="text-xs leading-4.5 text-fg-faint">
											{t("settings.mods.blocked", { names: blocked })}
										</span>
									)}
								</span>
								{size !== undefined && (
									<span className="shrink-0 text-xs text-fg-faint tabular-nums">
										{bytesToSize(size)}
									</span>
								)}
								<Switch
									id={id}
									checked={checked}
									disabled={!!blocked}
									onCheckedChange={(on) => onToggle(mod, on)}
								/>
							</label>
							{option && (
								<div className="flex flex-col gap-1.5 px-3 pb-2.5">
									<ModOptionFields
										option={option}
										onVersion={onVersion}
										onPick={onPick}
									/>
								</div>
							)}
						</div>
					);
				})}
				{!rows.length && (
					<p className="px-3 py-2.5 text-[13px] text-fg-subtle">
						{t("version.download.addons.none", { query: query.trim() })}
					</p>
				)}
			</div>
		</fieldset>
	);
};

/**
 * The game's updates and DLC, to switch on the ones installed along with
 * it. Switching one on turns on what it needs; off, what needs it. One that
 * is on has its versions and sources under it.
 */
const AddonPicker = ({ addons, ...props }: AddonPickerProps) => (
	<div className="flex flex-col gap-3">
		{KINDS.map((kind) => {
			const listed = addons.filter((mod) => modKind(mod) === kind);
			return (
				listed.length > 0 && (
					<AddonList key={kind} kind={kind} addons={listed} {...props} />
				)
			);
		})}
	</div>
);

export default AddonPicker;
