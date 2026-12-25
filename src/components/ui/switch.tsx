import type { ButtonHTMLAttributes } from "react";

interface SwitchProps
	extends Omit<
		ButtonHTMLAttributes<HTMLButtonElement>,
		"onChange" | "role" | "type" | "value"
	> {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
}

/**
 * An on/off toggle for settings that apply right away. A real button with the
 * switch role, so a `<label>` around it or pointing at its `id` toggles it.
 */
const Switch = ({
	checked,
	onCheckedChange,
	className = "",
	...props
}: SwitchProps) => (
	<button
		type="button"
		role="switch"
		aria-checked={checked}
		className={`group relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-switch transition-colors duration-150 ease-out-quint outline-none not-disabled:cursor-pointer focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-50 ${
			checked
				? "bg-switch-on"
				: "bg-switch-off not-disabled:hover:bg-switch-off-hover"
		} ${className}`}
		onClick={() => onCheckedChange(!checked)}
		{...props}
	>
		<span
			className={`size-3.5 rounded-switch-thumb shadow-(--shadow-thumb) transition-[transform,background-color] duration-150 ease-out-quint ${
				checked
					? "translate-x-4 bg-switch-thumb-on"
					: "translate-x-0.5 bg-switch-thumb-off"
			}`}
		/>
	</button>
);

export default Switch;
