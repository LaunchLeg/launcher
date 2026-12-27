import { RiArrowDownSLine, RiCheckLine } from "@remixicon/react";
import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";

interface SelectOption<T extends string> {
	value: T;
	label: ReactNode;
	// A second line under the label, in the open list only
	description?: ReactNode;
	// Shown but can't be picked; its description says why
	disabled?: boolean;
}

interface SelectProps<T extends string> {
	// Nothing is shown as picked while undefined
	value: T | undefined;
	options: SelectOption<T>[];
	onChange: (value: T) => void;
	disabled?: boolean;
	id?: string;
	className?: string;
	// sm: a quieter, shorter field for inside a list row or tile
	size?: "md" | "sm";
	"aria-label"?: string;
}

// Space between the field and its list
const GAP = 4;
// Letters typed this close together are one search
const TYPING_MS = 600;

/**
 * A dropdown that looks the same in every webview. The list is a popover kept
 * inside the field in the DOM, so opening it inside a modal dialog leaves the
 * dialog open, and Escape or a click elsewhere closes only the list. It is
 * placed by script, as WebKitGTK has no CSS anchor positioning.
 */
const Select = <T extends string>({
	value,
	options,
	onChange,
	disabled = false,
	id,
	className = "",
	size = "md",
	"aria-label": ariaLabel,
}: SelectProps<T>) => {
	const listId = useId();
	const triggerRef = useRef<HTMLButtonElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(0);
	// Opened with a key: shown at once, without its entrance
	const [byKeyboard, setByKeyboard] = useState(false);
	const typed = useRef({ text: "", at: 0 });

	const selected = options.findIndex((o) => o.value === value);
	const current = options[selected];

	const place = () => {
		const trigger = triggerRef.current;
		const list = listRef.current;
		if (!trigger || !list) return;
		const rect = trigger.getBoundingClientRect();
		list.style.minWidth = `${rect.width}px`;
		list.style.left = `${rect.left}px`;
		const height = list.offsetHeight;
		// Below the field when it fits, otherwise above it
		const below = rect.bottom + GAP + height <= window.innerHeight;
		list.style.top = `${below ? rect.bottom + GAP : Math.max(GAP, rect.top - GAP - height)}px`;
		// The list grows out of the field
		list.style.transformOrigin = below ? "top" : "bottom";
	};

	// Placed in the same step that shows it: the toggle event comes later, and
	// until then the list would stand in the window's corner
	const show = (keyboard: boolean) => {
		if (disabled || !listRef.current) return;
		flushSync(() => setByKeyboard(keyboard));
		listRef.current.showPopover();
		place();
		setOpen(true);
	};

	const hide = () => listRef.current?.hidePopover();

	const choose = (index: number) => {
		const option = options[index];
		if (option?.disabled) return;
		hide();
		triggerRef.current?.focus();
		if (option && option.value !== value) onChange(option.value);
	};

	// The list is placed once; moving the page under it closes it instead
	useEffect(() => {
		if (!open) return;
		const close = (event: Event) => {
			if (
				event.target instanceof Node &&
				listRef.current?.contains(event.target)
			)
				return;
			listRef.current?.hidePopover();
		};
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [open]);

	// Keep the highlighted option in view in a long list
	useEffect(() => {
		if (!open) return;
		document
			.getElementById(`${listId}-${active}`)
			?.scrollIntoView({ block: "nearest" });
	}, [open, active, listId]);

	// The option starting with what is being typed, as a native field finds
	// it: the same letter again goes on to the next one
	const findTyped = (key: string) => {
		const now = performance.now();
		const { text, at } = typed.current;
		const search = (now - at < TYPING_MS ? text : "") + key.toLowerCase();
		typed.current = { text: search, at: now };
		const repeated = [...search].every((letter) => letter === search[0]);
		const wanted = repeated ? search[0] : search;
		const from = open ? active : Math.max(0, selected);
		const labels = [
			...(listRef.current?.querySelectorAll("[data-option-label]") ?? []),
		].map((label) => label.textContent?.trim().toLowerCase() ?? "");
		for (let step = repeated ? 1 : 0; step <= options.length; step++) {
			const index = (from + step) % options.length;
			if (labels[index]?.startsWith(wanted) && !options[index].disabled)
				return index;
		}
		return -1;
	};

	const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		if (disabled) return;
		const last = options.length - 1;
		const typing = performance.now() - typed.current.at < TYPING_MS;
		if (
			event.key.length === 1 &&
			(event.key !== " " || (typing && typed.current.text)) &&
			!event.ctrlKey &&
			!event.metaKey &&
			!event.altKey
		) {
			event.preventDefault();
			const index = findTyped(event.key);
			if (index === -1) return;
			if (!open) show(true);
			setActive(index);
			return;
		}
		const move = (index: number) => {
			event.preventDefault();
			if (!open) show(true);
			setActive(Math.min(last, Math.max(0, index)));
		};
		switch (event.key) {
			case "ArrowDown":
				move(open ? active + 1 : Math.max(0, selected));
				break;
			case "ArrowUp":
				move(open ? active - 1 : Math.max(0, selected));
				break;
			case "Home":
				if (open) move(0);
				break;
			case "End":
				if (open) move(last);
				break;
			case "Enter":
			case " ":
				event.preventDefault();
				if (open) choose(active);
				else {
					setActive(Math.max(0, selected));
					show(true);
				}
				break;
			case "Tab":
				if (open) hide();
				break;
		}
	};

	return (
		<div className={`relative ${className}`}>
			<button
				ref={triggerRef}
				id={id}
				type="button"
				role="combobox"
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-controls={listId}
				aria-activedescendant={open ? `${listId}-${active}` : undefined}
				disabled={disabled}
				// The field is the list's invoker: clicking it while the list is
				// open closes the list instead of closing and reopening it
				popoverTarget={listId}
				onClick={(event) => {
					// In place of the browser opening it, which doesn't place it
					event.preventDefault();
					if (listRef.current?.matches(":popover-open")) {
						hide();
						return;
					}
					setActive(Math.max(0, selected));
					show(false);
				}}
				onKeyDown={onKeyDown}
				className={`flex w-full items-center justify-between gap-2 rounded-field border bg-well text-start text-fg ${size === "sm" ? "h-7 px-2 text-xs" : "h-9 px-3 text-[13px]"} transition-colors duration-150 ease-out-quint outline-none not-disabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-focus/30 disabled:opacity-50 ${
					open
						? "border-focus/80"
						: "border-line-field not-disabled:hover:border-line-hover"
				}`}
			>
				<span className="truncate">{current?.label}</span>
				<RiArrowDownSLine
					className={`size-4 shrink-0 text-fg-faint transition-transform duration-150 ease-out-quint ${open ? "rotate-180" : ""}`}
				/>
			</button>
			<div
				ref={listRef}
				id={listId}
				role="listbox"
				popover="auto"
				onToggle={(event) => {
					const opened = event.newState === "open";
					setOpen(opened);
					if (!opened) setByKeyboard(false);
				}}
				className={`fixed inset-auto m-0 max-h-64 overflow-y-auto rounded-menu border border-line-field bg-raised p-1 text-[13px] text-fg-soft shadow-(--shadow-menu) ${byKeyboard ? "" : "animate-menu-in"}`}
			>
				{options.map((option, index) => (
					// Keyboard use goes through the field, which keeps focus
					// biome-ignore lint/a11y/useKeyWithClickEvents: handled by the combobox
					<div
						key={option.value}
						id={`${listId}-${index}`}
						role="option"
						tabIndex={-1}
						aria-selected={index === selected}
						aria-disabled={option.disabled || undefined}
						data-active={index === active || undefined}
						onClick={() => choose(index)}
						onMouseMove={() => setActive(index)}
						className={`flex items-center justify-between gap-4 rounded-menu-item px-2 ${option.disabled ? "cursor-default opacity-50" : "cursor-pointer"} ${
							option.description ? "py-1.5" : "h-8"
						} ${index === active ? "bg-tint-strong text-fg" : ""}`}
					>
						{option.description ? (
							<span className="flex min-w-0 flex-col">
								<span data-option-label className="truncate">
									{option.label}
								</span>
								<span className="max-w-80 text-xs leading-4.5 text-fg-subtle">
									{option.description}
								</span>
							</span>
						) : (
							<span data-option-label className="truncate">
								{option.label}
							</span>
						)}
						{index === selected && (
							<RiCheckLine className="size-3.5 shrink-0 text-accent-300" />
						)}
					</div>
				))}
			</div>
		</div>
	);
};

export default Select;
