import { RiCloseLine, RiSearchLine } from "@remixicon/react";
import { useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import { TextInput } from "#components/ui/field.js";

interface SearchFieldProps {
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
	// "/" puts the cursor in it, from anywhere on the page
	shortcut?: boolean;
	className?: string;
}

// Typing somewhere already, where "/" is a character
const typing = (target: EventTarget | null) =>
	target instanceof HTMLElement &&
	(target.isContentEditable ||
		["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** A search box that clears with Escape or its button. */
const SearchField = ({
	value,
	onChange,
	placeholder,
	shortcut = false,
	className = "",
}: SearchFieldProps) => {
	const t = useTranslations();
	const ref = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!shortcut) return;
		const onKey = (event: KeyboardEvent) => {
			// An open dialog keeps the keyboard
			if (
				event.key !== "/" ||
				typing(event.target) ||
				document.querySelector("dialog[open]")
			)
				return;
			event.preventDefault();
			ref.current?.focus();
			ref.current?.select();
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [shortcut]);

	return (
		<div className={`shrink-0 ${className}`}>
			<TextInput
				ref={ref}
				type="search"
				icon={<RiSearchLine />}
				placeholder={placeholder}
				aria-label={placeholder}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Escape" && value) {
						event.preventDefault();
						onChange("");
					}
				}}
				trailing={
					value ? (
						<button
							type="button"
							onClick={() => {
								onChange("");
								ref.current?.focus();
							}}
							title={t("browse.search.clear")}
							aria-label={t("browse.search.clear")}
							className="flex size-7 cursor-pointer items-center justify-center rounded-chip text-fg-faint transition-colors duration-150 ease-out-quint outline-none hover:bg-tint-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
						>
							<RiCloseLine className="size-4" />
						</button>
					) : shortcut ? (
						<kbd className="pointer-events-none mr-1 flex h-5.5 items-center rounded-chip bg-tint-strong px-1.5 font-body text-[11px] text-fg-faint">
							/
						</kbd>
					) : undefined
				}
			/>
		</div>
	);
};

export default SearchField;
