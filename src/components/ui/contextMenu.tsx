import { RiCheckLine } from "@remixicon/react";
import {
	type ComponentType,
	createContext,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useErrors } from "#lib/core/hooks.js";

interface MenuItem {
	label: string;
	// Tells it from others with the same label
	key?: string;
	icon?: ComponentType<{ className?: string }>;
	onSelect: () => void | Promise<void>;
	// The action a click on the element itself would take, in bold
	primary?: boolean;
	// Removes or stops something
	danger?: boolean;
	disabled?: boolean;
	// One of a set to pick from: a check mark shows the current one, and
	// the others keep its space so the labels line up
	checked?: boolean;
	// Quiet text at the right, such as a state
	hint?: string;
}

// Names the items after it
interface MenuHeading {
	heading: string;
}

type MenuEntry = MenuItem | MenuHeading | "separator";

// What a menu was opened for, and where
interface OpenMenu {
	items: MenuEntry[];
	x: number;
	y: number;
	// Opened with the keyboard (the Menu key, Shift+F10): no animation, and
	// the first item takes focus
	keyboard: boolean;
	// Gets focus back when the menu closes
	invoker: HTMLElement | null;
}

type OpenHandler = (
	entries: MenuEntry[] | (() => MenuEntry[]),
) => (event: MouseEvent<HTMLElement>) => void;

const ContextMenuContext = createContext<OpenHandler | undefined>(undefined);

// Space kept between the menu and the window's edges
const EDGE = 4;

/** Drops separators at either end and next to each other. */
const tidy = (entries: MenuEntry[]) =>
	entries.filter(
		(entry, index) =>
			entry !== "separator" ||
			(index > 0 &&
				index < entries.length - 1 &&
				entries[index - 1] !== "separator" &&
				entries.slice(index + 1).some((next) => next !== "separator")),
	);

/**
 * The launcher's right-click menu: one at a time, for the whole window.
 * Elements ask for it with useContextMenu; the Menu key and Shift+F10 open
 * it too, under the focused element.
 */
const ContextMenuProvider = ({ children }: { children: ReactNode }) => {
	const [menu, setMenu] = useState<OpenMenu>();
	const listRef = useRef<HTMLDivElement>(null);
	const { showError } = useErrors();

	const open = useCallback<OpenHandler>(
		(entries) => (event) => {
			// An element inside this one already opened its own
			if (event.defaultPrevented) return;
			const items = tidy(typeof entries === "function" ? entries() : entries);
			if (!items.some((entry) => entry !== "separator")) return;
			event.preventDefault();
			const invoker = event.currentTarget;
			// A right click reports button 2; the keyboard reports 0
			const keyboard = event.button !== 2;
			const rect = invoker.getBoundingClientRect();
			setMenu({
				items,
				x: keyboard ? rect.left + 8 : event.clientX,
				y: keyboard ? rect.top + Math.min(rect.height, 40) : event.clientY,
				keyboard,
				invoker,
			});
		},
		[],
	);

	// Shows the menu by the pointer, flipped to stay inside the window
	useLayoutEffect(() => {
		const list = listRef.current;
		if (!menu || !list) return;
		if (!list.matches(":popover-open")) list.showPopover();
		const { offsetWidth: width, offsetHeight: height } = list;
		const left = menu.x + width + EDGE > window.innerWidth;
		const up = menu.y + height + EDGE > window.innerHeight;
		list.style.left = `${Math.max(EDGE, left ? menu.x - width : menu.x)}px`;
		list.style.top = `${Math.max(EDGE, up ? menu.y - height : menu.y)}px`;
		// It grows out of the corner at the pointer
		list.style.transformOrigin = `${left ? "right" : "left"} ${up ? "bottom" : "top"}`;
		if (menu.keyboard)
			list.querySelector<HTMLElement>('[role="menuitem"]:enabled')?.focus();
		else list.focus();
	}, [menu]);

	// It stays where it opened: scrolling, resizing or leaving the window
	// closes it
	useEffect(() => {
		if (!menu) return;
		const close = () => listRef.current?.hidePopover();
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		window.addEventListener("blur", close);
		return () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
			window.removeEventListener("blur", close);
		};
	}, [menu]);

	const choose = (item: MenuItem) => {
		listRef.current?.hidePopover();
		Promise.resolve()
			.then(item.onSelect)
			.catch((err) => showError(err));
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const items = [
			...event.currentTarget.querySelectorAll<HTMLElement>(
				'[role="menuitem"]:enabled',
			),
		];
		const at = items.indexOf(document.activeElement as HTMLElement);
		const focus = (index: number) => {
			event.preventDefault();
			items[(index + items.length) % items.length]?.focus();
		};
		switch (event.key) {
			case "ArrowDown":
				focus(at + 1);
				break;
			case "ArrowUp":
				focus(at < 0 ? -1 : at - 1);
				break;
			case "Home":
				focus(0);
				break;
			case "End":
				focus(-1);
				break;
			case "Tab":
				event.preventDefault();
				listRef.current?.hidePopover();
				break;
		}
	};

	return (
		<ContextMenuContext value={open}>
			{children}
			{menu && (
				<div
					ref={listRef}
					role="menu"
					tabIndex={-1}
					popover="auto"
					onKeyDown={onKeyDown}
					onContextMenu={(event) => event.preventDefault()}
					onToggle={(event) => {
						if (event.newState === "open") return;
						// A right click elsewhere closes the menu and opens the next
						// one before this event arrives: that one stays
						if (listRef.current?.matches(":popover-open")) return;
						// Focus goes back where it was, unless a click moved it on
						const inside = listRef.current?.contains(document.activeElement);
						if (inside || document.activeElement === document.body)
							menu.invoker?.focus({ preventScroll: true });
						setMenu(undefined);
					}}
					className={`fixed inset-auto m-0 flex max-h-[calc(100dvh-0.5rem)] min-w-52 flex-col overflow-y-auto rounded-menu border border-line-field bg-raised p-1 text-[13px] text-fg-soft shadow-(--shadow-menu) outline-none ${menu.keyboard ? "" : "animate-menu-in"}`}
				>
					{menu.items.map((entry, index) =>
						entry === "separator" ? (
							<hr
								// biome-ignore lint/suspicious/noArrayIndexKey: separators have nothing else to tell them apart
								key={`separator-${index}`}
								className="mx-1 my-1 h-px border-0 bg-line-field"
							/>
						) : "heading" in entry ? (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: headings can repeat, and a menu keeps its entries
								key={`heading-${index}`}
								className="truncate px-2 pt-1.5 pb-1 text-xs text-fg-subtle"
							>
								{entry.heading}
							</span>
						) : (
							<button
								key={entry.key ?? entry.label}
								type="button"
								role="menuitem"
								disabled={entry.disabled}
								onClick={() => choose(entry)}
								onMouseMove={(event) => event.currentTarget.focus()}
								className={`flex h-8 shrink-0 cursor-pointer flex-row items-center gap-2.5 rounded-menu-item px-2 text-start outline-none focus:bg-tint-strong disabled:cursor-default disabled:opacity-50 [&>svg]:size-4 [&>svg]:shrink-0 ${
									entry.danger
										? "text-danger-fg [&>svg]:text-danger-fg"
										: `[&>svg]:text-fg-subtle focus:[&>svg]:text-fg-soft ${entry.primary ? "font-medium text-fg-strong" : "focus:text-fg"}`
								}`}
							>
								{entry.checked !== undefined &&
									(entry.checked ? (
										<RiCheckLine className="text-accent-300!" />
									) : (
										<span className="size-4 shrink-0" />
									))}
								{entry.icon && <entry.icon />}
								<span className="truncate">{entry.label}</span>
								{entry.hint && (
									<span className="ms-auto ps-4 text-xs text-fg-subtle">
										{entry.hint}
									</span>
								)}
							</button>
						),
					)}
				</div>
			)}
		</ContextMenuContext>
	);
};

/**
 * Returns a right-click handler for an element: `onContextMenu={menu(...)}`.
 * Pass a function to build the items only when the menu opens; with no
 * items left, the element gets no menu.
 */
const useContextMenu = (): OpenHandler => {
	const open = use(ContextMenuContext);
	if (!open) throw new Error("useContextMenu outside ContextMenuProvider");
	return open;
};

export type { MenuEntry, MenuItem };
export { ContextMenuProvider, useContextMenu };
