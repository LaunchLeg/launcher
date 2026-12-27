import {
	RiArrowDownSLine,
	RiCheckLine,
	RiCloseLine,
	RiPriceTag3Line,
	RiSearchLine,
} from "@remixicon/react";
import {
	type KeyboardEvent,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { useTagLabel } from "#components/ui/tags.js";
import type { TagMatch } from "#lib/library/catalog.js";
import { matchesQuery } from "#lib/library/search.js";
import { sameTag } from "#lib/library/tags.js";

// From this many tags on, the list gets a search field
const SEARCH_FROM = 8;
// Space between the button and its list
const GAP = 4;

interface TagFilterProps {
	// The tags of the games listed, in their order
	tags: readonly string[];
	selected: readonly string[];
	match: TagMatch;
	// How many games each tag would leave, by its lowercase spelling
	counts: ReadonlyMap<string, number>;
	onChange: (selected: string[]) => void;
	onMatchChange: (match: TagMatch) => void;
}

/**
 * Picks any number of tags: a button that opens a list to tick them in,
 * with how many games each would leave, a search for long lists, and
 * whether the games need all of the tags or any of them.
 */
const TagFilter = ({
	tags,
	selected,
	match,
	counts,
	onChange,
	onMatchChange,
}: TagFilterProps) => {
	const t = useTranslations();
	const tagLabel = useTagLabel();
	const listId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");

	const isOn = (tag: string) => selected.some((on) => sameTag(on, tag));
	const toggle = (tag: string) =>
		onChange(
			isOn(tag)
				? selected.filter((on) => !sameTag(on, tag))
				: [...selected, tag],
		);

	const shown = useMemo(
		() => tags.filter((tag) => matchesQuery(tagLabel(tag), search)),
		[tags, search, tagLabel],
	);

	// Under the button, kept inside the window
	const place = () => {
		const trigger = triggerRef.current;
		const panel = panelRef.current;
		if (!trigger || !panel) return;
		const rect = trigger.getBoundingClientRect();
		const left = Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8);
		panel.style.left = `${Math.max(8, left)}px`;
		panel.style.top = `${rect.bottom + GAP}px`;
	};

	// Placed once: scrolling the page under it or resizing closes it
	useEffect(() => {
		if (!open) return;
		const close = (event: Event) => {
			if (
				event.target instanceof Node &&
				panelRef.current?.contains(event.target)
			)
				return;
			panelRef.current?.hidePopover();
		};
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [open]);

	// Up and down move between the tags
	const onListKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const boxes = [
			...event.currentTarget.querySelectorAll<HTMLInputElement>(
				"input:enabled",
			),
		];
		const at = boxes.indexOf(document.activeElement as HTMLInputElement);
		const next = event.key === "ArrowDown" ? at + 1 : at - 1;
		if (next < 0 && searchRef.current) {
			event.preventDefault();
			searchRef.current.focus();
			return;
		}
		const box = boxes[Math.min(boxes.length - 1, Math.max(0, next))];
		if (!box) return;
		event.preventDefault();
		box.focus();
	};

	const active = selected.length > 0;

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				popoverTarget={listId}
				onClick={(event) => {
					// Placed in the same step that shows it: the toggle event comes
					// later, and until then it would stand in the window's corner
					event.preventDefault();
					const panel = panelRef.current;
					if (!panel) return;
					if (panel.matches(":popover-open")) {
						panel.hidePopover();
						return;
					}
					flushSync(() => setSearch(""));
					panel.showPopover();
					place();
					setOpen(true);
					(searchRef.current ?? panel).focus();
				}}
				aria-haspopup="dialog"
				aria-expanded={open}
				className={`inline-flex h-9 shrink-0 cursor-pointer flex-row items-center gap-1.5 rounded-field border pr-2 pl-2.5 text-[13px] whitespace-nowrap transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
					active || open
						? "border-focus/60 bg-tint-strong text-fg-strong"
						: "border-line-field bg-well text-fg-muted hover:border-line-hover hover:text-fg"
				}`}
			>
				<RiPriceTag3Line
					className={`size-4 shrink-0 ${active ? "text-highlight" : "text-fg-faint"}`}
				/>
				{t("browse.filter.tags")}
				{active && (
					<span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-pill bg-button-primary px-1 text-[11px] font-medium text-button-primary-fg tabular-nums">
						{selected.length}
					</span>
				)}
				<RiArrowDownSLine
					className={`size-4 shrink-0 text-fg-faint transition-transform duration-150 ease-out-quint ${open ? "rotate-180" : ""}`}
				/>
			</button>
			<div
				ref={panelRef}
				id={listId}
				popover="auto"
				role="dialog"
				aria-label={t("browse.filter.tags")}
				onToggle={(event) => setOpen(event.newState === "open")}
				tabIndex={-1}
				className="fixed inset-auto m-0 hidden w-80 origin-top flex-col open:flex overflow-clip rounded-menu border border-line-field bg-raised text-[13px] text-fg-soft shadow-(--shadow-menu) outline-none animate-menu-in"
			>
				{tags.length >= SEARCH_FROM && (
					<div className="relative border-b border-line-field p-1.5">
						<RiSearchLine className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-fg-faint" />
						<input
							ref={searchRef}
							type="search"
							value={search}
							onChange={(event) => setSearch(event.target.value)}
							onKeyDown={(event) => {
								if (event.key !== "ArrowDown") return;
								event.preventDefault();
								panelRef.current
									?.querySelector<HTMLInputElement>(
										"input[type=checkbox]:enabled",
									)
									?.focus();
							}}
							placeholder={t("browse.filter.tags_search")}
							aria-label={t("browse.filter.tags_search")}
							className="h-8 w-full rounded-field border border-line-field bg-well pr-2 pl-8 text-[13px] text-fg outline-none placeholder:text-fg-faint focus:border-focus/80"
						/>
					</div>
				)}
				<fieldset
					onKeyDown={onListKeyDown}
					className="m-0 flex max-h-[min(18rem,40dvh)] min-w-0 flex-col overflow-y-auto border-0 p-1"
				>
					<legend className="sr-only">{t("browse.filter.tags")}</legend>
					{shown.map((tag) => {
						const on = isOn(tag);
						const count = counts.get(tag.toLowerCase()) ?? 0;
						// A tag that would leave no games, unless it is already on
						const empty = !on && count === 0;
						return (
							<label
								key={tag}
								className={`relative flex h-8 shrink-0 flex-row items-center gap-2.5 rounded-menu-item px-2 has-focus-visible:bg-tint-strong ${
									empty
										? "cursor-default text-fg-faint"
										: "cursor-pointer hover:bg-tint-strong hover:text-fg"
								}`}
							>
								<input
									type="checkbox"
									checked={on}
									disabled={empty}
									onChange={() => toggle(tag)}
									className="peer sr-only"
								/>
								<span
									aria-hidden
									className={`flex size-4 shrink-0 items-center justify-center rounded-chip border transition-colors duration-150 ease-out-quint ${
										on
											? "border-transparent bg-button-primary text-button-primary-fg"
											: "border-line-hover"
									}`}
								>
									{on && <RiCheckLine className="size-3.5" />}
								</span>
								<span className={`grow truncate ${on ? "text-fg-strong" : ""}`}>
									{tagLabel(tag)}
								</span>
								<span className="shrink-0 text-xs text-fg-faint tabular-nums">
									{count}
								</span>
							</label>
						);
					})}
					{shown.length === 0 && (
						<span className="px-2 py-2 text-fg-faint">
							{t("browse.filter.tags_none")}
						</span>
					)}
				</fieldset>
				<div className="flex flex-row items-center justify-between gap-2 border-t border-line-field p-1.5">
					<fieldset className="m-0 flex min-w-0 flex-row rounded-field border-0 bg-well p-0.5">
						<legend className="sr-only">{t("browse.filter.match")}</legend>
						{(["all", "any"] as const).map((mode) => (
							<label
								key={mode}
								className="relative flex h-7 cursor-pointer items-center rounded-field px-2.5 text-xs whitespace-nowrap text-fg-subtle transition-colors duration-150 ease-out-quint hover:text-fg has-checked:bg-raised has-checked:font-medium has-checked:text-fg-strong has-checked:shadow-(--shadow-thumb) has-focus-visible:ring-2 has-focus-visible:ring-focus/60"
							>
								<input
									type="radio"
									name={`${listId}-match`}
									checked={match === mode}
									onChange={() => onMatchChange(mode)}
									className="sr-only"
								/>
								{t(`browse.filter.match_${mode}`)}
							</label>
						))}
					</fieldset>
					{active && (
						<button
							type="button"
							onClick={() => onChange([])}
							className="inline-flex h-7 shrink-0 cursor-pointer flex-row items-center gap-1 rounded-button px-2 text-xs whitespace-nowrap text-fg-subtle transition-colors duration-150 ease-out-quint outline-none hover:bg-tint-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
						>
							<RiCloseLine className="size-3.5" />
							{t("browse.filter.tags_clear")}
						</button>
					)}
				</div>
			</div>
		</>
	);
};

export default TagFilter;
