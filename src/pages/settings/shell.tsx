import {
	RiDownload2Fill,
	RiDownload2Line,
	RiSettings3Fill,
	RiSettings3Line,
} from "@remixicon/react";
import {
	type ComponentType,
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { launcherDraftScope, useHasDraft } from "#components/settings/draft.js";
import Select from "#components/ui/select.js";
import type { SettingsSection } from "#lib/system/links.js";
import SettingsSearch from "#pages/settings/search.js";
import { DownloadStatus } from "#schema/download.js";

// The pieces both settings pages share: an instance's (every section) and
// the launcher's own (only the launcher-wide ones)

interface NavItemProps {
	label: string;
	icon: ComponentType<{ className?: string }>;
	// The same glyph filled, marking the open section
	activeIcon: ComponentType<{ className?: string }>;
	active: boolean;
	onSelect: () => void;
	// Quiet figure at the end of the row, like how many mods are on
	meta?: string;
	// The section has changes that are not applied yet
	pending?: boolean;
}

const NavItem = ({
	label,
	icon: Icon,
	activeIcon: ActiveIcon,
	active,
	onSelect,
	meta,
	pending,
}: NavItemProps) => {
	const t = useTranslations();
	const pendingLabel = t("settings.mods.pending", { count: 1 });
	return (
		<button
			type="button"
			data-section
			aria-current={active ? "page" : undefined}
			onClick={onSelect}
			className={`relative flex h-10 w-full cursor-pointer flex-row items-center gap-3 rounded-nav-item px-2.5 text-sm font-medium transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
				active
					? "bg-nav-active text-fg-strong before:absolute before:inset-y-3 before:-left-2 before:w-0.5 before:rounded-r-nav-marker before:bg-nav-marker"
					: "text-fg-subtle hover:bg-nav-hover hover:text-fg-soft"
			}`}
		>
			{active ? (
				<ActiveIcon className="size-4.5 shrink-0" />
			) : (
				<Icon className="size-4.5 shrink-0" />
			)}
			<span className="grow truncate text-start">{label}</span>
			{meta && (
				<span className="text-xs text-fg-faint tabular-nums">{meta}</span>
			)}
			{pending && !active && (
				<span
					role="img"
					aria-label={pendingLabel}
					title={pendingLabel}
					className="size-1.5 shrink-0 rounded-dot bg-accent-300"
				/>
			)}
		</button>
	);
};

/**
 * Each section's name, as the sidebar and the heading show it. `inGame`: next
 * to a game's own settings, where the launcher's say whose they are.
 */
const useSectionLabels = (inGame = false): Record<SettingsSection, string> => {
	const t = useTranslations();
	return {
		instance: t("settings.tabs.instance"),
		mods: t("settings.tabs.mods"),
		app: t("settings.tabs.app"),
		launcher: inGame
			? t("settings.tabs.launcher")
			: t("version.actions.settings"),
		downloads: t("settings.tabs.downloads"),
		storage: t("settings.storage.title"),
	};
};

interface LauncherSectionsProps {
	inGame?: boolean;
	active: SettingsSection;
	onSelect: (section: SettingsSection) => void;
}

/**
 * Downloads and Launcher: the same two rows on either settings page, always
 * at the bottom of the sidebar.
 */
const LauncherSections = ({
	inGame,
	active,
	onSelect,
}: LauncherSectionsProps) => {
	const labels = useSectionLabels(inGame);
	// How much is in the queue, next to Downloads
	const { downloadState } = useDownload();
	const queued = downloadState.filter(
		(i) => i.status !== DownloadStatus.Done,
	).length;
	const launcherPending = useHasDraft(launcherDraftScope("launcher"));

	return (
		<div className="mt-auto flex flex-col gap-0.5">
			<NavItem
				label={labels.downloads}
				icon={RiDownload2Line}
				activeIcon={RiDownload2Fill}
				active={active === "downloads"}
				onSelect={() => onSelect("downloads")}
				meta={queued ? String(queued) : undefined}
			/>
			<NavItem
				label={labels.launcher}
				icon={RiSettings3Line}
				activeIcon={RiSettings3Fill}
				// The disk space page opens from the launcher's settings
				active={active === "launcher" || active === "storage"}
				onSelect={() => onSelect("launcher")}
				pending={launcherPending}
			/>
		</div>
	);
};

interface SettingsSidebarProps {
	children: ReactNode;
}

const SettingsSidebar = ({ children }: SettingsSidebarProps) => {
	const t = useTranslations();
	return (
		<nav
			aria-label={t("a11y.settings_nav")}
			className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r border-line bg-sidebar px-2 py-2 text-fg-strong max-[56rem]:w-52 max-[42rem]:w-44"
		>
			{children}
		</nav>
	);
};

// The back link at the top of the sidebar
const backLinkClass =
	"flex h-12 shrink-0 flex-row items-center gap-2.5 rounded-nav-item pr-2 pl-1 transition-colors duration-150 ease-out-quint outline-none hover:bg-nav-hover focus-visible:ring-2 focus-visible:ring-focus/60";

interface SettingsBodyProps {
	section: SettingsSection;
	inGame?: boolean;
	children: ReactNode;
}

// Fewer groups than this need no index or search
const INDEX_FROM = 3;

interface IndexEntry {
	section: HTMLElement;
	title: string;
}

/**
 * The groups of a long settings page and which one it shows. It reads the
 * page's titled cards (SettingsSection), so it follows groups that come and
 * go. A closed tab's are left out, but count for whether to offer the search,
 * which finds settings on every tab.
 */
const useSectionIndex = (
	section: SettingsSection,
	scrollRef: RefObject<HTMLDivElement | null>,
	contentRef: RefObject<HTMLDivElement | null>,
) => {
	const [entries, setEntries] = useState<IndexEntry[]>([]);
	const [current, setCurrent] = useState(0);
	const [total, setTotal] = useState(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: each section brings a page of its own
	useEffect(() => {
		const content = contentRef.current;
		const scroller = scrollRef.current;
		if (!content || !scroller) return;
		let frame = 0;
		const all = () => [
			...content.querySelectorAll<HTMLElement>(
				"section[data-settings-section]",
			),
		];
		const read = () =>
			all()
				.filter((section) => !section.closest("[hidden]"))
				.map((section) => ({
					section,
					title: section.querySelector("h2")?.textContent?.trim() ?? "",
				}))
				.filter((entry) => entry.title);
		// The last group whose title has passed the top, or the last one once
		// the page is scrolled to its end. One that fits whole doesn't scroll,
		// and shows its first.
		const locate = (list: IndexEntry[]) => {
			const top = scroller.getBoundingClientRect().top + 24;
			const atEnd =
				scroller.scrollTop > 0 &&
				scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
			if (atEnd) return list.length - 1;
			let found = 0;
			list.forEach((entry, index) => {
				if (entry.section.getBoundingClientRect().top <= top) found = index;
			});
			return found;
		};
		let list = read();
		const update = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				list = read();
				setEntries(list);
				setTotal(all().length);
				setCurrent(locate(list));
			});
		};
		const onScroll = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => setCurrent(locate(list)));
		};
		update();
		const observer = new MutationObserver(update);
		observer.observe(content, {
			childList: true,
			subtree: true,
			attributeFilter: ["hidden"],
		});
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			observer.disconnect();
			scroller.removeEventListener("scroll", onScroll);
		};
	}, [section, scrollRef, contentRef]);

	// A short page needs no index
	return {
		entries: entries.length < INDEX_FROM ? [] : entries,
		current,
		searchable: total >= INDEX_FROM,
	};
};

const jumpTo = (entry: IndexEntry | undefined) =>
	entry?.section.scrollIntoView({ block: "start" });

/** The groups beside the page, in a window with the room. */
const SectionIndex = ({
	entries,
	current,
}: Pick<ReturnType<typeof useSectionIndex>, "entries" | "current">) => {
	const t = useTranslations();
	if (!entries.length) return null;
	return (
		<nav
			aria-label={t("settings.on_this_page")}
			className="sticky top-0 hidden flex-col gap-0.5 self-start pt-4 pr-6 pl-2 @min-[72rem]:flex"
		>
			<span className="px-2.5 pb-1.5 text-xs text-fg-faint">
				{t("settings.on_this_page")}
			</span>
			{entries.map((entry, index) => (
				<button
					key={entry.title}
					type="button"
					aria-current={index === current ? "location" : undefined}
					onClick={() => jumpTo(entry)}
					className={`relative flex h-7 max-w-56 cursor-pointer flex-row items-center truncate rounded-nav-item px-2.5 text-start text-[13px] transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
						index === current
							? "text-fg before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-nav-marker before:bg-nav-marker"
							: "text-fg-subtle hover:bg-nav-hover hover:text-fg-soft"
					}`}
				>
					<span className="truncate">{entry.title}</span>
				</button>
			))}
		</nav>
	);
};

/** The open section under its heading, with an index of its groups. */
const SettingsBody = ({ section, inGame, children }: SettingsBodyProps) => {
	const t = useTranslations();
	const labels = useSectionLabels(inGame);
	const scrollRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);
	const index = useSectionIndex(section, scrollRef, contentRef);
	return (
		<div className="flex h-full min-w-0 flex-col text-fg-strong">
			{/* Room for the page's scrollbar here too, so the two stay in line */}
			<div className="shrink-0 overflow-hidden border-b border-line [scrollbar-gutter:stable]">
				<div className="mx-auto flex h-12 max-w-2xl flex-row items-center justify-between gap-4 px-6 box-content @min-[80rem]:max-w-3xl">
					<h1 className="type-heading shrink-0 text-base text-fg">
						{labels[section]}
					</h1>
					{/* The index of a window too narrow to have it beside the page */}
					{index.entries.length > 0 && (
						<Select
							size="sm"
							value={String(index.current)}
							options={index.entries.map((entry, at) => ({
								value: String(at),
								label: entry.title,
							}))}
							onChange={(at) => jumpTo(index.entries[Number(at)])}
							aria-label={t("settings.on_this_page")}
							className="ml-auto w-44 shrink-0 @min-[72rem]:hidden"
						/>
					)}
					{index.searchable && (
						<SettingsSearch key={section} content={contentRef} />
					)}
				</div>
			</div>
			<div
				ref={scrollRef}
				className="grow overflow-y-auto [scrollbar-gutter:stable]"
			>
				{/* The page in the middle column, as wide as the heading's; the
				    index in the right one */}
				<div className="grid grid-cols-[1fr_minmax(0,45rem)_1fr] @min-[80rem]:grid-cols-[1fr_minmax(0,51rem)_1fr]">
					<div
						key={section}
						ref={contentRef}
						className="col-start-2 min-w-0 px-6 pt-4 pb-6"
					>
						{children}
					</div>
					<SectionIndex entries={index.entries} current={index.current} />
				</div>
			</div>
		</div>
	);
};

export type { NavItemProps };
export {
	backLinkClass,
	LauncherSections,
	NavItem,
	SettingsBody,
	SettingsSidebar,
	useSectionLabels,
};
