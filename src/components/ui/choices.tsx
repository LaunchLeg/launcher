import { type ReactNode, useId } from "react";

interface Choice<T extends string> {
	value: T;
	label: ReactNode;
	hint?: ReactNode;
	disabled?: boolean;
}

interface ChoicesProps<T extends string> {
	// What there is to choose, above the tiles
	legend: ReactNode;
	options: Choice<T>[];
	value: T | undefined;
	onChange: (value: T) => void;
}

/** A tile's edge and hover, for links that look like the tiles here too. */
const tileEdge = (picked: boolean) =>
	picked ? "border-focus" : "border-line-field hover:border-line-hover";

/**
 * A choice the user should not miss: every option is a tile in view, unlike
 * in a Select, and the picked one is marked. They are radio inputs, so the
 * arrow keys move between them.
 */
const Choices = <T extends string>({
	legend,
	options,
	value,
	onChange,
}: ChoicesProps<T>) => {
	const name = useId();
	return (
		<fieldset className="min-w-0">
			<legend className="mb-2 text-sm font-medium text-fg">{legend}</legend>
			<div className="grid grid-cols-2 gap-2">
				{options.map((option) => {
					const picked = option.value === value;
					return (
						<label
							key={option.value}
							className={`flex min-w-0 flex-row items-start gap-2.5 rounded-field border px-3 py-2.5 transition-colors duration-150 ease-out-quint has-focus-visible:ring-2 has-focus-visible:ring-focus/60 ${
								option.disabled
									? "border-line-field opacity-60"
									: `cursor-pointer ${tileEdge(picked)}`
							} ${picked ? "bg-tint-strong" : "bg-well"}`}
						>
							<input
								type="radio"
								name={name}
								value={option.value}
								checked={picked}
								disabled={option.disabled}
								onChange={() => onChange(option.value)}
								className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent-400 outline-none disabled:cursor-default"
							/>
							<span className="flex min-w-0 flex-col gap-0.5">
								<span className="text-sm leading-5 font-medium break-words text-fg">
									{option.label}
								</span>
								{option.hint && (
									<span className="text-xs leading-4.5 break-words text-fg-subtle">
										{option.hint}
									</span>
								)}
							</span>
						</label>
					);
				})}
			</div>
		</fieldset>
	);
};

export { tileEdge };
export default Choices;
