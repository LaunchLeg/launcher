import {
	RiFolder3Line,
	RiFolderOpenLine,
	RiPencilLine,
} from "@remixicon/react";
import type {
	InputHTMLAttributes,
	ReactNode,
	Ref,
	TextareaHTMLAttributes,
} from "react";

// Shared look of every text control: a recessed well with a hairline that
// turns accent while it has focus
const well =
	"w-full rounded-field border border-line-field bg-well text-[13px] text-fg placeholder:text-fg-faint transition-colors duration-150 ease-out-quint outline-none not-disabled:hover:border-line-hover focus:border-focus/80 focus-visible:ring-2 focus-visible:ring-focus/30 disabled:opacity-50";

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
	ref?: Ref<HTMLInputElement>;
	// Paths, arguments and other text that is typed exactly
	mono?: boolean;
	// Shown inside the field on the left
	icon?: ReactNode;
	// Shown inside the field on the right, like a button acting on its value
	trailing?: ReactNode;
}

/** A real `<input>`, so forms, `name`, `required` and `reset()` keep working. */
const TextInput = ({
	mono = false,
	icon,
	trailing,
	className = "",
	type = "text",
	...props
}: TextInputProps) => (
	<div className={`relative w-full ${className}`}>
		{icon && (
			<span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-fg-faint [&>svg]:size-4">
				{icon}
			</span>
		)}
		<input
			type={type}
			className={`${well} h-9 text-ellipsis ${icon ? "pl-9" : "pl-3"} ${trailing ? "pr-10" : "pr-3"} ${mono ? "font-mono text-xs" : ""}`}
			{...props}
		/>
		{trailing && (
			<span className="absolute inset-y-0 right-1 flex items-center">
				{trailing}
			</span>
		)}
	</div>
);

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
	mono?: boolean;
}

const TextArea = ({
	mono = false,
	className = "",
	...props
}: TextAreaProps) => (
	<textarea
		className={`${well} min-h-18 resize-y px-3 py-2 leading-5 ${mono ? "font-mono text-xs" : ""} ${className}`}
		{...props}
	/>
);

interface PathFieldProps {
	value: string;
	placeholder?: string;
	// Without it the folder is only shown
	onPick?: () => void;
	// Opens the folder in the file manager; the button shows only when given
	onOpen?: () => void;
	openLabel?: string;
	disabled?: boolean;
	id?: string;
}

/**
 * A folder on disk. The path itself is the button that changes it, so there
 * is no fake read-only input to click through; one that can't be changed here
 * is plain output.
 */
const PathField = ({
	value,
	placeholder,
	onPick,
	onOpen,
	openLabel,
	disabled = false,
	id,
}: PathFieldProps) => (
	<div className="flex w-full flex-row gap-1.5">
		{onPick ? (
			<button
				id={id}
				type="button"
				title={value || undefined}
				disabled={disabled}
				onClick={onPick}
				className={`${well} group flex h-9 min-w-0 flex-row items-center gap-2 px-3 text-start not-disabled:cursor-pointer`}
			>
				<RiFolder3Line className="size-4 shrink-0 text-fg-faint" />
				<span
					className={`grow truncate font-mono text-xs ${value ? "" : "text-fg-faint"}`}
				>
					{value || placeholder}
				</span>
				<RiPencilLine className="size-4 shrink-0 text-fg-faint transition-colors duration-150 group-hover:text-fg-soft" />
			</button>
		) : (
			<output
				id={id}
				title={value || undefined}
				className="flex h-9 w-full min-w-0 flex-row items-center gap-2 rounded-field border border-line-soft px-3 text-fg-muted"
			>
				<RiFolder3Line className="size-4 shrink-0 text-fg-faint" />
				<span className="grow truncate font-mono text-xs">
					{value || placeholder}
				</span>
			</output>
		)}
		{onOpen && (
			<button
				type="button"
				title={openLabel}
				aria-label={openLabel}
				onClick={onOpen}
				className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-field bg-tint-strong text-fg-muted transition-colors duration-150 ease-out-quint outline-none hover:bg-tint-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
			>
				<RiFolderOpenLine className="size-4" />
			</button>
		)}
	</div>
);

export { PathField, TextArea, TextInput };
