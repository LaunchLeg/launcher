import type { InputHTMLAttributes, ReactNode } from "react";

interface RadioRowProps
	extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "onChange"> {
	id: string;
	// A checkbox picks any number; radios one of those sharing a name
	type?: "radio" | "checkbox";
	name?: string;
	checked: boolean;
	onSelect: () => void;
	label: ReactNode;
	hint?: ReactNode;
	// At the right of the row, such as a badge or a details button
	trailing?: ReactNode;
}

/**
 * One option of a choice, as a row of a settings card: a real radio input,
 * so arrow keys move within its group (or a checkbox), with a label and a
 * hint.
 */
const RadioRow = ({
	id,
	type = "radio",
	name,
	checked,
	onSelect,
	label,
	hint,
	trailing,
	disabled,
	...props
}: RadioRowProps) => (
	<div
		className={`flex flex-row items-start gap-3 px-3 py-2.5 transition-colors duration-150 ease-out-quint ${
			checked ? "bg-tint" : ""
		} ${disabled ? "opacity-60" : "hover:bg-tint-faint"}`}
	>
		<input
			id={id}
			type={type}
			name={name}
			checked={checked}
			disabled={disabled}
			onChange={onSelect}
			className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent-400 disabled:cursor-default"
			{...props}
		/>
		<label
			htmlFor={id}
			className={`flex min-w-0 flex-1 flex-col gap-0.5 ${disabled ? "" : "cursor-pointer"}`}
		>
			<span className="text-[13px] leading-5 text-fg">{label}</span>
			{hint && (
				<span className="text-xs leading-4.5 text-fg-subtle">{hint}</span>
			)}
		</label>
		{trailing && (
			<div className="flex shrink-0 flex-row items-center gap-1.5">
				{trailing}
			</div>
		)}
	</div>
);

export default RadioRow;
