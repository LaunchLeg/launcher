import {
	RiAddLine,
	RiArrowLeftLine,
	RiCheckLine,
	RiExternalLinkLine,
} from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { type ReactNode, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl";
import { useTimeAgo } from "#components/shell/games.js";
import Button from "#components/ui/button.js";
import { settingsCard } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import Tabs from "#components/ui/tabs.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	type SiteAbout,
	type SiteMod,
	type SiteRelease,
	siteAbout,
	siteReleases,
	withNeeds,
} from "#lib/mods/sites/index.js";
import type { Block } from "#lib/mods/sites/text.js";
import type { ModSource } from "#schema/registry.js";

/** What its author wrote about a mod, its links opened in the browser. */
const SiteText = ({ blocks }: { blocks: Block[] }) => (
	<div className="flex flex-col gap-2 text-[13px] leading-5 wrap-anywhere text-fg-muted">
		{blocks.map(({ kind, spans }, index) => {
			const content: ReactNode = spans.map(({ text, bold, code, link }, at) => {
				const style = `${bold ? "font-medium text-fg" : ""} ${code ? "rounded-chip bg-tint px-1 font-mono text-xs" : ""}`;
				// A list that never changes
				const key = `${at}`;
				return link ? (
					<button
						key={key}
						type="button"
						title={link}
						onClick={() => openUrl(link)}
						className={`cursor-pointer text-start underline decoration-line-strong underline-offset-2 outline-none hover:text-fg-strong focus-visible:ring-2 focus-visible:ring-focus/60 ${style}`}
					>
						{text}
					</button>
				) : (
					<span key={key} className={style}>
						{text}
					</span>
				);
			});
			const key = `${index}`;
			if (kind === "heading")
				return (
					<h4 key={key} className="pt-1 text-sm font-medium text-fg">
						{content}
					</h4>
				);
			if (kind === "code")
				return (
					<pre
						key={key}
						className="overflow-x-auto rounded-inset bg-tint px-3 py-2 font-mono text-xs"
					>
						{content}
					</pre>
				);
			if (kind === "item")
				return (
					<div key={key} className="flex flex-row gap-2 ps-1">
						<span aria-hidden className="text-fg-faint">
							•
						</span>
						<p className="min-w-0 whitespace-pre-line">{content}</p>
					</div>
				);
			return (
				<p key={key} className="whitespace-pre-line">
					{content}
				</p>
			);
		})}
	</div>
);

interface Loaded {
	about?: SiteAbout;
	releases?: SiteRelease[];
	// The others that adding it brings
	needs?: SiteRelease[];
	failure?: unknown;
}

interface SiteModPageProps {
	source: ModSource;
	mod: SiteMod;
	site: string;
	// The ids of the site's mods already added
	there: string[];
	disabled: boolean;
	busy: boolean;
	onBack: () => void;
	onAdd: (release: SiteRelease) => void;
}

type PageTab = "about" | "needs" | "versions";

/** One mod of a site: what it is, what it brings along, and its versions. */
const SiteModPage = ({
	source,
	mod,
	site,
	there,
	disabled,
	busy,
	onBack,
	onAdd,
}: SiteModPageProps) => {
	const t = useTranslations();
	const format = useFormatter();
	const timeAgo = useTimeAgo();
	const { errorText } = useErrors();
	const [tab, setTab] = useState<PageTab>("about");
	const [loaded, setLoaded] = useState<Loaded>({});
	const [attempt, setAttempt] = useState(0);
	const { id } = mod;
	const added = there.includes(id);

	// biome-ignore lint/correctness/useExhaustiveDependencies: read once per opening, with what was added then
	useEffect(() => {
		let stale = false;
		const put = (part: Loaded) => {
			if (!stale) setLoaded((before) => ({ ...before, ...part }));
		};
		setLoaded({});
		siteAbout(source, id)
			.then((about) => put({ about }))
			.catch((failure) => put({ failure }));
		siteReleases(source, id)
			.then(async (releases) => {
				put({ releases });
				if (releases.length !== 1) return;
				const all = await withNeeds(source, releases[0], there);
				put({ needs: all.filter((release) => release.id !== id) });
			})
			// Adding it says what is wrong
			.catch((err) => console.warn("Reading what a mod needs failed:", err));
		return () => {
			stale = true;
		};
	}, [source, id, attempt]);

	const { about, releases, needs, failure } = loaded;
	const single = releases?.length === 1 ? releases[0] : undefined;
	const size = single?.size ?? about?.size;
	const updated = Date.parse(about?.updated ?? "");
	const facts = [
		mod.author,
		mod.downloads !== undefined &&
			t("settings.mods.sites.downloads", { count: mod.downloads }),
		size !== undefined && bytesToSize(size),
		!Number.isNaN(updated) &&
			t("settings.mods.sites.updated", { when: timeAgo(updated) }),
	].filter(Boolean);
	const files = releases && releases.length > 1 ? releases : undefined;
	const tabs: { id: PageTab; label: string; badge?: number }[] = [
		{ id: "about", label: t("settings.mods.sites.tabs.about") },
		...(needs?.length
			? [
					{
						id: "needs" as const,
						label: t("settings.mods.sites.tabs.needs"),
						badge: needs.length,
					},
				]
			: []),
		...(files || about?.versions.length
			? [
					{
						id: "versions" as const,
						label: t(
							files
								? "settings.mods.sites.tabs.files"
								: "settings.mods.sites.tabs.versions",
						),
					},
				]
			: []),
	];
	const open = tabs.some((one) => one.id === tab) ? tab : "about";
	const loading = !about && failure === undefined;

	return (
		<div className="flex h-[62dvh] flex-col gap-3">
			<div className="flex flex-row items-center gap-3">
				<Button
					variant="ghost"
					size="icon"
					aria-label={t("common.back")}
					title={t("common.back")}
					onClick={onBack}
				>
					<RiArrowLeftLine />
				</Button>
				<div className="flex min-w-0 flex-1 flex-col">
					<h3 className="truncate text-base font-medium text-fg-strong">
						{mod.name}
					</h3>
					<span className="truncate text-xs text-fg-subtle">
						{facts.join(" · ")}
					</span>
				</div>
				<Button
					variant="ghost"
					size="icon"
					aria-label={t("settings.mods.sites.open_page", {
						name: mod.name,
						site,
					})}
					onClick={() => openUrl(mod.page)}
				>
					<RiExternalLinkLine />
				</Button>
				{files && !added ? (
					<Button variant="primary" onClick={() => setTab("versions")}>
						{t("settings.mods.sites.see_files")}
					</Button>
				) : (
					<Button
						variant="primary"
						disabled={added || disabled || !single}
						onClick={() => single && onAdd(single)}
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
				)}
			</div>
			{!!needs?.length && !added && (
				<span className="text-xs text-fg-subtle">
					{t("settings.mods.sites.also_adds", { count: needs.length })}
				</span>
			)}
			<Tabs
				tabs={tabs}
				value={open}
				onChange={setTab}
				label={t("settings.mods.tabs.label")}
				className="min-h-0 flex-1 [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:overflow-y-auto"
			>
				{open === "about" &&
					(loading ? (
						<div className="flex justify-center py-4" role="status">
							<Spinner className="size-5 text-fg-faint" />
							<span className="sr-only">
								{t("settings.mods.sites.loading")}
							</span>
						</div>
					) : failure !== undefined ? (
						<div className="flex flex-col items-center gap-2 py-4 text-center text-[13px] text-fg-subtle">
							{errorText(failure)}
							<Button size="sm" onClick={() => setAttempt(attempt + 1)}>
								{t("settings.mods.sites.retry")}
							</Button>
						</div>
					) : about?.text.length ? (
						<SiteText blocks={about.text} />
					) : (
						<p className="text-[13px] text-fg-subtle">
							{mod.description ?? t("settings.mods.sites.no_text")}
						</p>
					))}
				{open === "needs" && (
					<ul className={settingsCard}>
						{needs?.map((release) => (
							<li
								key={release.id}
								className="flex flex-row items-center justify-between gap-3 px-3 py-2 text-[13px] text-fg"
							>
								<span className="min-w-0 truncate">{release.name}</span>
								<span className="shrink-0 text-xs text-fg-faint tabular-nums">
									{[
										release.label,
										release.size !== undefined && bytesToSize(release.size),
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</li>
						))}
					</ul>
				)}
				{open === "versions" && (
					<ul className={settingsCard}>
						{(files
							? files.map((release) => ({
									...about?.versions.find(
										({ label }) => label === release.label,
									),
									label: release.label,
									size: release.size,
									release,
								}))
							: (about?.versions ?? []).map((version) => ({
									...version,
									release: undefined,
								}))
						).map(({ label, date, size, release }) => (
							<li
								key={release?.version ?? `${label}|${date}`}
								className="flex min-h-9 flex-row items-center justify-between gap-3 px-3 py-1.5 text-[13px] text-fg"
							>
								<span className="min-w-0 truncate">{label}</span>
								<span className="flex shrink-0 flex-row items-center gap-3 text-xs text-fg-faint tabular-nums">
									{[
										date &&
											format.dateTime(new Date(date), { dateStyle: "medium" }),
										size !== undefined && bytesToSize(size),
									]
										.filter(Boolean)
										.join(" · ")}
									{release && !added && (
										<Button
											size="sm"
											disabled={disabled}
											aria-label={t("settings.mods.sites.add_label", {
												name: label,
											})}
											onClick={() => onAdd(release)}
										>
											<RiAddLine />
											{t("settings.mods.sites.add")}
										</Button>
									)}
								</span>
							</li>
						))}
					</ul>
				)}
			</Tabs>
		</div>
	);
};

export default SiteModPage;
