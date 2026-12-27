import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";

interface Tab<T extends string> {
	id: T;
	label: ReactNode;
	// A small count or mark after the label
	badge?: ReactNode;
}

interface TabListProps<T extends string> {
	tabs: Tab<T>[];
	value: T;
	onChange: (id: T) => void;
	// What the tab list is for, for screen readers
	label: string;
	// What the ids of the tabs and their panel start with (see tabPanel)
	base: string;
	className?: string;
}

interface TabsProps<T extends string> extends Omit<TabListProps<T>, "base"> {
	children: ReactNode;
}

/** What makes an element the open tab's panel. */
const tabPanel = (base: string, value: string) => ({
	role: "tabpanel",
	id: `${base}-panel`,
	"aria-labelledby": `${base}-tab-${value}`,
});

/**
 * A row of tabs with an underline under the open one. Arrow keys, Home and
 * End move between tabs, as the ARIA tabs pattern has it.
 */
const TabList = <T extends string>({
	tabs,
	value,
	onChange,
	label,
	base,
	className = "",
}: TabListProps<T>) => {
	const buttons = useRef<(HTMLButtonElement | null)[]>([]);
	const index = Math.max(
		0,
		tabs.findIndex((tab) => tab.id === value),
	);
	const go = (next: number) => {
		const at = (next + tabs.length) % tabs.length;
		onChange(tabs[at].id);
		buttons.current[at]?.focus();
	};
	const onKeyDown = (event: KeyboardEvent) => {
		const keys: Record<string, number> = {
			ArrowRight: index + 1,
			ArrowLeft: index - 1,
			Home: 0,
			End: tabs.length - 1,
		};
		if (!(event.key in keys)) return;
		event.preventDefault();
		go(keys[event.key]);
	};
	return (
		<div
			role="tablist"
			aria-label={label}
			className={`flex flex-row gap-4 border-b border-line ${className}`}
			onKeyDown={onKeyDown}
		>
			{tabs.map((tab, i) => {
				const open = tab.id === value;
				return (
					<button
						key={tab.id}
						ref={(el) => {
							buttons.current[i] = el;
						}}
						type="button"
						role="tab"
						id={`${base}-tab-${tab.id}`}
						aria-selected={open}
						aria-controls={`${base}-panel`}
						tabIndex={open ? 0 : -1}
						onClick={() => onChange(tab.id)}
						className={`-mb-px flex h-9 cursor-pointer flex-row items-center gap-1.5 border-b-2 px-0.5 text-[13px] transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
							open
								? "border-accent-400 text-fg"
								: "border-transparent text-fg-subtle hover:text-fg"
						}`}
					>
						{tab.label}
						{tab.badge !== undefined && (
							<span className="text-[11px] text-fg-faint tabular-nums">
								{tab.badge}
							</span>
						)}
					</button>
				);
			})}
		</div>
	);
};

/** Tabs with the open one's panel below. */
const Tabs = <T extends string>({
	children,
	className = "",
	...list
}: TabsProps<T>) => {
	const base = useId();
	const open = list.tabs.find(({ id }) => id === list.value) ?? list.tabs[0];
	return (
		<div className={`flex min-w-0 flex-col gap-3 ${className}`}>
			<TabList {...list} base={base} />
			<div
				{...tabPanel(base, open?.id ?? "")}
				className="flex min-w-0 flex-col gap-3"
			>
				{children}
			</div>
		</div>
	);
};

export type { Tab };
export { TabList, tabPanel };
export default Tabs;
