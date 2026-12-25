import { RiCloseLine } from "@remixicon/react";
import { type KeyboardEvent, type ReactNode, useState } from "react";
import { quoteArg, tokenizeArgs } from "#lib/launch/options.js";

interface ChipInputProps {
	id?: string;
	value: string[];
	onChange: (tokens: string[]) => void;
	// Chips shown before the user's, not editable: what they add to
	before?: ReactNode;
	placeholder?: string;
	disabled?: boolean;
	// Names a chip for its remove button
	removeLabel: (token: string) => string;
	"aria-label"?: string;
}

// Quotes typed so far are all closed
const balanced = (text: string) => (text.match(/"/g)?.length ?? 0) % 2 === 0;

/**
 * Startup arguments as chips, one per argument. Typing a space (outside
 * quotes), Enter or leaving the field turns the text into chips; pasting a
 * whole line splits it the way the launch does (tokenizeArgs). Clicking a
 * chip puts it back into the field to edit; Backspace in an empty field
 * takes the last one back.
 */
const ChipInput = ({
	id,
	value,
	onChange,
	before,
	placeholder,
	disabled,
	removeLabel,
	"aria-label": ariaLabel,
}: ChipInputProps) => {
	const [text, setText] = useState("");

	const commit = (raw: string) => {
		const tokens = tokenizeArgs(raw);
		if (tokens.length) onChange([...value, ...tokens]);
		setText("");
	};
	const onType = (raw: string) => {
		if (/\s$/.test(raw) && balanced(raw)) commit(raw);
		else setText(raw);
	};
	const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Enter") {
			event.preventDefault();
			commit(text);
		} else if (event.key === "Backspace" && !text && value.length) {
			event.preventDefault();
			setText(quoteArg(value[value.length - 1]));
			onChange(value.slice(0, -1));
		}
	};
	const edit = (index: number) => {
		if (disabled) return;
		const rest = value.filter((_, i) => i !== index);
		// What was being typed becomes a chip first
		const typed = tokenizeArgs(text);
		onChange([...rest, ...typed]);
		setText(quoteArg(value[index]));
	};

	return (
		<div
			className={`flex min-h-9 w-full flex-row flex-wrap items-center gap-1 rounded-field border border-line-field bg-well px-1.5 py-1 transition-colors duration-150 ease-out-quint focus-within:border-focus/80 focus-within:ring-2 focus-within:ring-focus/30 ${
				disabled ? "opacity-50" : "hover:border-line-hover"
			}`}
		>
			{before}
			{value.map((token, index) => (
				<span
					// Arguments repeat; their place is what tells them apart
					// biome-ignore lint/suspicious/noArrayIndexKey: see above
					key={index}
					className="flex max-w-full flex-row items-center rounded-inset bg-tint-strong font-mono text-xs text-fg"
				>
					<button
						type="button"
						disabled={disabled}
						onClick={() => edit(index)}
						className="cursor-text truncate py-0.5 pr-1 pl-1.5 outline-none focus-visible:ring-2 focus-visible:ring-focus/60"
					>
						{quoteArg(token)}
					</button>
					<button
						type="button"
						disabled={disabled}
						aria-label={removeLabel(token)}
						onClick={() => onChange(value.filter((_, i) => i !== index))}
						className="flex h-full cursor-pointer items-center px-0.5 text-fg-faint outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60 [&>svg]:size-3.5"
					>
						<RiCloseLine />
					</button>
				</span>
			))}
			<input
				id={id}
				aria-label={ariaLabel}
				spellCheck={false}
				disabled={disabled}
				value={text}
				placeholder={value.length ? undefined : placeholder}
				onChange={(e) => onType(e.target.value)}
				onKeyDown={onKeyDown}
				onBlur={() => text && commit(text)}
				onPaste={(e) => {
					const pasted = e.clipboardData.getData("text");
					if (!/\s/.test(pasted.trim())) return;
					e.preventDefault();
					commit(`${text}${pasted}`);
				}}
				className="h-6 min-w-24 flex-1 bg-transparent px-1 font-mono text-xs text-fg outline-none placeholder:font-body placeholder:text-[13px] placeholder:text-fg-faint"
			/>
		</div>
	);
};

export default ChipInput;
