import { RiInformationLine } from "@remixicon/react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import RadioRow from "#components/ui/radio.js";
import { settingsCard } from "#components/ui/settings.js";
import { isExclusiveGroup } from "#lib/mods/core.js";
import {
	type OpenDetails,
	SettingsButton,
	StatusLine,
	VersionSelect,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/controls.js";
import ModTile from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/tile.js";
import type { ModsView } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/view.js";
import {
	type Group,
	MOD_KINDS,
	type ModDetails,
	modKind,
} from "#schema/registry.js";

interface ListProps {
	list: ModDetails[];
	view: ModsView;
	onOpen: OpenDetails;
}

/** The name and description over a group. */
const SectionHeading = ({
	name,
	description,
	badge,
}: {
	name: string;
	description?: string;
	badge?: ReactNode;
}) => (
	<div className="flex flex-col gap-0.5 px-0.5 pb-0.5">
		<h2 className="type-label flex flex-row items-center gap-2 text-[13px] text-fg-subtle">
			{name}
			{badge}
		</h2>
		{description && (
			<span className="text-xs leading-4.5 text-fg-faint">{description}</span>
		)}
	</div>
);

/** An exclusive group: one of its mods, or none when it isn't required. */
const ChoiceSection = ({
	group,
	list,
	view,
	onOpen,
}: ListProps & { group: Group }) => {
	const t = useTranslations();
	const { wanted, frozen } = view;
	const members = list.filter((mod) => mod.group === group.id);
	const isRequired = view.rules.required.has(group.id);
	return (
		<section className="flex flex-col gap-1.5">
			<SectionHeading
				name={group.name}
				description={group.description}
				badge={
					isRequired && (
						<span className="rounded-inset bg-tint-strong px-1.5 py-0.5 text-[11px] leading-4 text-fg-muted">
							{t("settings.mods.group.required")}
						</span>
					)
				}
			/>
			<div className={settingsCard}>
				{members.map((mod) => {
					const status = view.statusOf(mod);
					return (
						<RadioRow
							key={mod.id}
							id={`mod-group-${group.id}-${mod.id}`}
							name={`mod-group-${group.id}`}
							checked={wanted(mod)}
							disabled={
								frozen || (!wanted(mod) && view.switchLocked(mod)) || !!status
							}
							onSelect={() => view.setWanted(mod, true)}
							label={mod.name}
							hint={
								<span className="flex flex-col gap-0.5">
									{mod.description && <span>{mod.description}</span>}
									<span className="text-[11px] leading-4">
										<StatusLine mod={mod} view={view} status={status} />
									</span>
								</span>
							}
							trailing={
								<>
									<VersionSelect mod={mod} view={view} />
									<SettingsButton mod={mod} view={view} onOpen={onOpen} />
									<Button
										variant="ghost"
										size="icon"
										className="size-7"
										aria-label={t("settings.mods.details", {
											name: mod.name,
										})}
										onClick={() => onOpen(mod)}
									>
										<RiInformationLine />
									</Button>
								</>
							}
						/>
					);
				})}
				{!isRequired && (
					<RadioRow
						id={`mod-group-${group.id}-none`}
						name={`mod-group-${group.id}`}
						checked={!members.some(wanted)}
						disabled={frozen}
						onSelect={() => {
							for (const mod of members.filter(wanted))
								view.setWanted(mod, false);
						}}
						label={t("settings.mods.group.none")}
					/>
				)}
			</div>
		</section>
	);
};

/** Tiles in rows, and what to show after them. */
const TileGrid = ({
	list,
	view,
	onOpen,
	children,
}: ListProps & { children?: ReactNode }) => (
	<div
		className={`grid gap-2 ${list.length === 1 ? "" : "grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]"}`}
	>
		{list.map((mod) => (
			<ModTile key={mod.id} mod={mod} view={view} onOpen={onOpen} />
		))}
		{children}
	</div>
);

interface SectionsProps extends ListProps {
	groups: Group[];
	// Off when only the user's own mods are shown
	showRegistry: boolean;
	// Shown in place of an empty list
	empty: string;
}

/**
 * The mods of a list in the app's groups, in their order: an exclusive one
 * as a choice, another one as tiles. The mods without a group come last,
 * under Other once a group of tiles is shown.
 */
const GroupSections = ({
	list,
	groups: all,
	showRegistry,
	empty,
	view,
	onOpen,
}: SectionsProps) => {
	const t = useTranslations();
	const groups = all.filter((group) =>
		list.some((mod) => mod.group === group.id),
	);
	const tileGroups = groups.filter((group) => !isExclusiveGroup(group));
	const ungrouped = list.filter(
		(mod) => !mod.group || !all.some((group) => group.id === mod.group),
	);
	return (
		<>
			{groups.map((group) =>
				isExclusiveGroup(group) ? (
					<ChoiceSection
						key={group.id}
						group={group}
						list={list}
						view={view}
						onOpen={onOpen}
					/>
				) : showRegistry ? (
					<section key={group.id} className="flex flex-col gap-1.5">
						<SectionHeading name={group.name} description={group.description} />
						<TileGrid
							list={list.filter((mod) => mod.group === group.id)}
							view={view}
							onOpen={onOpen}
						/>
					</section>
				) : null,
			)}

			{showRegistry && ungrouped.length > 0 && tileGroups.length > 0 && (
				<section className="flex flex-col gap-1.5">
					<SectionHeading name={t("settings.mods.category.other")} />
					<TileGrid list={ungrouped} view={view} onOpen={onOpen} />
				</section>
			)}

			{showRegistry &&
				!tileGroups.length &&
				(ungrouped.length > 0 || !groups.length) && (
					<TileGrid list={ungrouped} view={view} onOpen={onOpen}>
						{!list.length && (
							<span className="col-span-full px-0.5 py-2 text-[13px] text-fg-subtle">
								{empty}
							</span>
						)}
					</TileGrid>
				)}
		</>
	);
};

/**
 * The registry's mods. Updates and DLC are listed apart from the mods, each
 * kind in its own section, once there is more than plain mods.
 */
const ModSections = (props: SectionsProps) => {
	const t = useTranslations();
	const { list } = props;
	const kinds = MOD_KINDS.filter((kind) =>
		list.some((mod) => modKind(mod) === kind),
	);
	const byKind = kinds.length > 1 || (kinds.length === 1 && kinds[0] !== "mod");
	if (!byKind) return <GroupSections {...props} />;
	return kinds.map((kind) => (
		<section key={kind} className="flex flex-col gap-2.5">
			<h2 className="type-heading px-0.5 text-sm text-fg">
				{t(`settings.mods.kind.${kind}`)}
			</h2>
			<GroupSections
				{...props}
				list={list.filter((mod) => modKind(mod) === kind)}
			/>
		</section>
	));
};

export default ModSections;
