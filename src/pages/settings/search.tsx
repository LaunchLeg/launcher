import { type RefObject, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { goTo } from "#components/settings/goTo.js";
import SearchField from "#components/shell/search.js";
import { matchesQuery } from "#lib/library/search.js";

interface Found {
	setting: HTMLElement;
	label: string;
	group: string;
}

// More than this is a search too short to help
const MOST = 8;
const GAP = 4;

/** The settings on the page (see components/ui/settings) that match a search. */
const findSettings = (content: HTMLElement, query: string): Found[] =>
	[...content.querySelectorAll<HTMLElement>("[data-setting]")].flatMap(
		(setting) => {
			const text = (part: string) =>
				setting.querySelector(part)?.textContent?.trim() ?? "";
			const label = text("[data-setting-label]");
			const group =
				setting
					.closest("section[data-settings-section]")
					?.querySelector("h2")
					?.textContent?.trim() ?? "";
			return label &&
				[label, text("[data-setting-hint]"), group].some((part) =>
					matchesQuery(part, query),
				)
				? [{ setting, label, group }]
				: [];
		},
	);

/**
 * Finds a setting of the open page by its name, description or group. It
 * reads the page, so only settings that are there now are found.
 */
const SettingsSearch = ({
	content,
}: {
	content: RefObject<HTMLElement | null>;
}) => {
	const t = useTranslations();
	const [query, setQuery] = useState("");
	const box = useRef<HTMLElement>(null);
	const list = useRef<HTMLUListElement>(null);
	const results = useRef<HTMLDivElement>(null);
	const searching = !!query.trim();
	const found =
		searching && content.current
			? findSettings(content.current, query)
					// Those named so before those that only mention it
					.sort(
						(a, b) =>
							Number(matchesQuery(b.label, query)) -
							Number(matchesQuery(a.label, query)),
					)
					.slice(0, MOST)
			: [];
	// Over the page, since the bar the field is in clips what it holds
	useEffect(() => {
		if (!searching) return;
		const place = () => {
			const field = box.current?.getBoundingClientRect();
			if (!field || !results.current) return;
			results.current.style.top = `${field.bottom + GAP}px`;
			results.current.style.left = `${Math.max(GAP, field.right - results.current.offsetWidth)}px`;
		};
		results.current?.showPopover();
		place();
		window.addEventListener("resize", place);
		return () => window.removeEventListener("resize", place);
	}, [searching]);
	const pick = ({ setting }: Found) => {
		setQuery("");
		goTo(setting);
	};
	const step = (from: Element | null, by: number) => {
		const items = [...(list.current?.querySelectorAll("button") ?? [])];
		items[items.indexOf(from as HTMLButtonElement) + by]?.focus();
	};

	return (
		<search
			ref={box}
			className="w-64 min-w-0"
			onKeyDown={(event) => {
				if (!searching) return;
				if (event.key === "ArrowDown" || event.key === "ArrowUp") {
					event.preventDefault();
					step(document.activeElement, event.key === "ArrowDown" ? 1 : -1);
				} else if (event.key === "Escape") setQuery("");
				else if (
					event.key === "Enter" &&
					event.target instanceof HTMLInputElement &&
					found[0]
				) {
					event.preventDefault();
					pick(found[0]);
				}
			}}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget)) setQuery("");
			}}
		>
			<SearchField
				shortcut
				value={query}
				onChange={setQuery}
				placeholder={t("settings.search.label")}
			/>
			{searching && (
				<div
					ref={results}
					popover="manual"
					className="fixed inset-auto m-0 w-80 rounded-menu border border-line-field bg-raised p-1 text-fg-soft shadow-(--shadow-menu)"
				>
					{found.length > 0 ? (
						<ul ref={list} aria-label={t("settings.search.label")}>
							{found.map((item) => (
								<li key={`${item.group}|${item.label}`}>
									<button
										type="button"
										onClick={() => pick(item)}
										className="flex w-full cursor-pointer flex-col rounded-menu-item px-2.5 py-1.5 text-start outline-none hover:bg-tint-hover focus-visible:bg-tint-hover"
									>
										<span className="text-[13px] text-fg">{item.label}</span>
										<span className="text-xs text-fg-subtle">{item.group}</span>
									</button>
								</li>
							))}
						</ul>
					) : (
						<p
							role="status"
							className="px-2.5 py-1.5 text-[13px] text-fg-subtle"
						>
							{t("settings.search.empty", { query: query.trim() })}
						</p>
					)}
				</div>
			)}
		</search>
	);
};

export default SettingsSearch;
