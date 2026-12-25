import {
	RiAddLine,
	RiCheckLine,
	RiErrorWarningLine,
	RiExternalLinkLine,
	RiPuzzle2Line,
	RiSearchLine,
} from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import { settingsCard } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import { LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	type SiteCategory,
	type SiteMod,
	type SiteRelease,
	type SiteSort,
	searchSite,
	siteCategories,
	siteName,
	siteReleases,
} from "#lib/mods/sites/index.js";
import SiteModPage from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/sitePage.js";
import type { LocalMod } from "#schema/library.js";
import type { ModSource } from "#schema/registry.js";

const SITES_DIALOG = "mod-sites-dialog";
const SEARCH_DELAY_MS = 400;
const SORTS: SiteSort[] = ["popular", "newest", "updated"];

interface Found {
	mods: SiteMod[];
	page: number;
	more: boolean;
}

/** A site's mods for what is typed, a page at a time. */
const useSearch = (
	source: ModSource | undefined,
	query: string,
	sort: SiteSort,
	category: string | undefined,
) => {
	const [found, setFound] = useState<Found | undefined>();
	const [failure, setFailure] = useState<unknown>();
	const [loading, setLoading] = useState(false);
	// Only the last search's answer counts
	const asked = useRef(0);

	const load = useCallback(
		async (page: number) => {
			if (!source) return;
			asked.current += 1;
			const ask = asked.current;
			setLoading(true);
			setFailure(undefined);
			try {
				const { mods, more } = await searchSite(source, {
					query,
					page,
					sort,
					category,
				});
				if (ask !== asked.current) return;
				setFound((before) => {
					const kept = page > 1 ? (before?.mods ?? []) : [];
					const ids = new Set(kept.map((mod) => mod.id));
					return {
						// A list that moved on meanwhile repeats some
						mods: [...kept, ...mods.filter((mod) => !ids.has(mod.id))],
						page,
						more,
					};
				});
			} catch (err) {
				if (ask === asked.current) setFailure(err);
			} finally {
				if (ask === asked.current) setLoading(false);
			}
		},
		[source, query, sort, category],
	);

	useEffect(() => {
		setFound(undefined);
		setLoading(!!source);
		const timer = setTimeout(() => load(1), query ? SEARCH_DELAY_MS : 0);
		return () => {
			clearTimeout(timer);
			asked.current += 1;
		};
	}, [load, source, query]);

	return { found, failure, loading, load };
};

/** What the site's mods can be narrowed to; none until it is known. */
const useCategories = (source: ModSource | undefined) => {
	const [categories, setCategories] = useState<SiteCategory[]>([]);
	useEffect(() => {
		setCategories([]);
		if (!source) return;
		let stale = false;
		siteCategories(source)
			.then((found) => {
				if (!stale) setCategories(found);
			})
			// The list works without them
			.catch((err) => console.warn("Reading the categories failed:", err));
		return () => {
			stale = true;
		};
	}, [source]);
	return categories;
};

interface ModRowProps {
	mod: SiteMod;
	site: string;
	added: boolean;
	disabled: boolean;
	busy: boolean;
	// The files to pick from, once asked for
	files?: SiteRelease[];
	onOpen: () => void;
	onAdd: () => void;
	onPick: (release: SiteRelease) => void;
}

const ModRow = ({
	mod,
	site,
	added,
	disabled,
	busy,
	files,
	onOpen,
	onAdd,
	onPick,
}: ModRowProps) => {
	const t = useTranslations();
	const [broken, setBroken] = useState(false);
	const about = [
		mod.author,
		mod.downloads !== undefined &&
			t("settings.mods.sites.downloads", { count: mod.downloads }),
	].filter(Boolean);
	return (
		<li className="flex flex-col gap-2 px-3 py-2">
			<div className="group relative flex flex-row items-center gap-3">
				{/* The row opens the mod; its buttons sit above that */}
				<button
					type="button"
					aria-label={t("settings.mods.details", { name: mod.name })}
					onClick={onOpen}
					className="absolute -inset-x-3 -inset-y-2 cursor-pointer outline-none hover:bg-tint-faint focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-inset"
				/>
				{mod.icon && !broken ? (
					<img
						src={mod.icon}
						alt=""
						loading="lazy"
						onError={() => setBroken(true)}
						className="pointer-events-none relative size-10 shrink-0 rounded-field bg-tint object-cover"
					/>
				) : (
					<span className="pointer-events-none relative flex size-10 shrink-0 items-center justify-center rounded-field bg-tint text-fg-faint">
						<RiPuzzle2Line className="size-5" />
					</span>
				)}
				<div className="pointer-events-none relative flex min-w-0 flex-1 flex-col">
					<span className="flex min-w-0 flex-row items-baseline gap-2">
						<span className="truncate text-[13px] leading-5 text-fg">
							{mod.name}
						</span>
						<span className="shrink-0 text-[11px] text-fg-faint">
							{about.join(" · ")}
						</span>
					</span>
					{mod.description && (
						<span className="line-clamp-2 text-xs leading-4.5 text-fg-subtle">
							{mod.description}
						</span>
					)}
				</div>
				<Button
					variant="ghost"
					size="icon"
					className="relative"
					aria-label={t("settings.mods.sites.open_page", {
						name: mod.name,
						site,
					})}
					onClick={() => openUrl(mod.page)}
				>
					<RiExternalLinkLine />
				</Button>
				<Button
					variant="secondary"
					size="sm"
					className="relative"
					disabled={added || disabled}
					aria-label={
						added
							? undefined
							: t("settings.mods.sites.add_label", { name: mod.name })
					}
					onClick={onAdd}
				>
					{busy ? (
						<Spinner className="size-4" />
					) : added ? (
						<RiCheckLine />
					) : (
						<RiAddLine />
					)}
					{added
						? t("settings.mods.sites.added")
						: t("settings.mods.sites.add")}
				</Button>
			</div>
			{files && !added && (
				<div className="flex flex-col gap-1 ps-13">
					<span className="text-xs text-fg-subtle">
						{t("settings.mods.sites.pick_file")}
					</span>
					{files.map((file) => (
						<Button
							key={file.version}
							variant="ghost"
							size="sm"
							disabled={disabled}
							onClick={() => onPick(file)}
						>
							<span className="min-w-0 flex-1 truncate text-left font-mono text-xs">
								{file.label}
							</span>
							{file.size !== undefined && (
								<span className="shrink-0 text-xs text-fg-faint">
									{bytesToSize(file.size)}
								</span>
							)}
						</Button>
					))}
				</div>
			)}
		</li>
	);
};

interface ModBrowserProps {
	sources: ModSource[];
	open: boolean;
	onClose: () => void;
	mods: LocalMod[];
	// Resolves once the mod is listed, with its download still to come
	onAdd: (source: ModSource, release: SiteRelease) => Promise<void>;
	disabled: boolean;
}

/** Looks for mods on the sites the registry names, and adds them. */
const ModBrowser = ({
	sources,
	open,
	onClose,
	mods,
	onAdd,
	disabled,
}: ModBrowserProps) => {
	const t = useTranslations();
	const { errorText, showError } = useErrors();
	const [index, setIndex] = useState(0);
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<SiteSort>("popular");
	const [category, setCategory] = useState("");
	// The mod whose page is open over the list
	const [shown, setShown] = useState<SiteMod | undefined>();
	const source = sources[index] ?? sources[0];
	// The same source keeps being it, whatever the registry was read again
	const sourceKey = JSON.stringify(source);
	const [asked, setAsked] = useState<ModSource | undefined>();
	useEffect(() => {
		setAsked(open ? (JSON.parse(sourceKey) as ModSource) : undefined);
	}, [open, sourceKey]);
	const { found, failure, loading, load } = useSearch(
		asked,
		query.trim(),
		sort,
		category || undefined,
	);
	const categories = useCategories(asked);

	// The mod being added, and the one whose file is to be picked
	const [busy, setBusy] = useState<string | undefined>();
	const [picking, setPicking] = useState<
		{ id: string; files: SiteRelease[] } | undefined
	>();
	const site = siteName(source.type);
	const added = new Set(
		mods.flatMap(({ origin }) =>
			origin?.site === source.type ? [origin.id] : [],
		),
	);

	const during = async (id: string, work: () => Promise<void>) => {
		setBusy(id);
		try {
			await work();
		} catch (err) {
			await showError(err);
		} finally {
			setBusy(undefined);
		}
	};
	const pick = (release: SiteRelease) =>
		during(release.id, async () => {
			await onAdd(source, release);
			setPicking(undefined);
		});
	const add = (mod: SiteMod) =>
		during(mod.id, async () => {
			const releases = await siteReleases(source, mod.id);
			if (!releases.length)
				throw new LauncherError("errors.mod_sites.no_files", undefined, {
					name: mod.name,
				});
			if (releases.length > 1) setPicking({ id: mod.id, files: releases });
			else await onAdd(source, releases[0]);
		});

	return (
		<Dialog
			id={SITES_DIALOG}
			width="lg"
			title={t("settings.mods.sites.title")}
			description={t("settings.mods.sites.description")}
			onClose={() => {
				setShown(undefined);
				onClose();
			}}
		>
			{shown && asked && (
				<SiteModPage
					source={asked}
					mod={shown}
					site={site}
					there={[...added]}
					disabled={disabled || busy !== undefined}
					busy={busy === shown.id}
					onBack={() => setShown(undefined)}
					onAdd={pick}
				/>
			)}
			{/* Kept behind the page, where it was scrolled to */}
			<div className={`flex-col gap-4 ${shown ? "hidden" : "flex"}`}>
				<div className="flex flex-col gap-2">
					<div className="flex flex-row items-center gap-2">
						{sources.length > 1 && (
							<Select
								className="w-44"
								value={String(index)}
								options={sources.map(({ type }, at) => ({
									value: String(at),
									label: siteName(type),
								}))}
								onChange={(next) => {
									setIndex(Number(next));
									setCategory("");
									setPicking(undefined);
								}}
							/>
						)}
						<TextInput
							icon={<RiSearchLine />}
							placeholder={t("settings.mods.sites.search", { site })}
							aria-label={t("settings.mods.sites.search", { site })}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
					<div className="flex flex-row items-center gap-2">
						<Select
							className="w-44"
							aria-label={t("settings.mods.sites.sort.label")}
							value={sort}
							options={SORTS.map((value) => ({
								value,
								label: t(`settings.mods.sites.sort.${value}`),
							}))}
							onChange={setSort}
						/>
						{categories.length > 0 && (
							<Select
								className="w-56"
								aria-label={t("settings.mods.sites.category.label")}
								value={category}
								options={[
									{ value: "", label: t("settings.mods.sites.category.all") },
									...categories.map(({ id, name }) => ({
										value: id,
										label: name,
									})),
								]}
								onChange={setCategory}
							/>
						)}
					</div>
				</div>
				{/* relative: the text for screen readers below is absolute, and would
			    make the dialog itself scroll */}
				<div className="relative flex h-[50dvh] flex-col gap-3 overflow-y-auto">
					{!!found?.mods.length && (
						<ul className={settingsCard}>
							{found.mods.map((mod) => (
								<ModRow
									key={mod.id}
									mod={mod}
									site={site}
									added={added.has(mod.id)}
									disabled={disabled || busy !== undefined}
									busy={busy === mod.id}
									files={picking?.id === mod.id ? picking.files : undefined}
									onOpen={() => setShown(mod)}
									onAdd={() => add(mod)}
									onPick={pick}
								/>
							))}
						</ul>
					)}
					{loading ? (
						<div className="flex justify-center py-4" role="status">
							<Spinner className="size-5 text-fg-faint" />
							<span className="sr-only">
								{t("settings.mods.sites.loading")}
							</span>
						</div>
					) : failure !== undefined ? (
						<div className="flex flex-col items-center gap-2 py-4 text-center text-[13px] text-fg-subtle">
							{errorText(failure)}
							<Button
								variant="secondary"
								size="sm"
								onClick={() => load(found ? found.page + 1 : 1)}
							>
								{t("settings.mods.sites.retry")}
							</Button>
						</div>
					) : found?.more ? (
						<Button
							variant="ghost"
							size="sm"
							className="self-center"
							onClick={() => load(found.page + 1)}
						>
							{t("settings.mods.sites.more")}
						</Button>
					) : found && !found.mods.length ? (
						<span className="py-4 text-center text-[13px] text-fg-subtle">
							{t("settings.mods.sites.none")}
						</span>
					) : null}
				</div>
			</div>
			<div className="flex flex-row items-center gap-2 text-xs leading-4.5 text-fg-subtle">
				<RiErrorWarningLine className="size-4 shrink-0 text-warning" />
				{t("settings.mods.sites.warning")}
			</div>
		</Dialog>
	);
};

export { SITES_DIALOG };
export default ModBrowser;
