import type { ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "danger" | "destructive" | "ghost";
type Size = "sm" | "md" | "lg" | "icon";

// Typography, edge width and colours come from the theme (see app.css)
const base =
	"inline-flex shrink-0 flex-row items-center justify-center gap-1.5 rounded-button type-button transition-[color,background-color,border-color,scale] duration-150 ease-out-quint outline-0 not-disabled:cursor-pointer not-disabled:active:scale-97 focus-visible:ring-2 focus-visible:ring-focus/60 disabled:opacity-50 disabled:cursor-default";

const variants: Record<Variant, string> = {
	primary:
		"bg-button-primary not-disabled:hover:bg-button-primary-hover text-button-primary-fg not-disabled:hover:text-button-primary-fg-hover border-button-primary-border",
	secondary:
		"bg-button-secondary not-disabled:hover:bg-button-secondary-hover text-button-secondary-fg not-disabled:hover:text-button-secondary-fg-hover border-button-secondary-border",
	danger:
		"bg-button-danger not-disabled:hover:bg-button-danger-hover text-button-danger-fg not-disabled:hover:text-button-danger-fg-hover border-button-danger-border",
	// Looks like secondary until hovered, for actions that remove something
	destructive:
		"bg-button-destructive not-disabled:hover:bg-button-destructive-hover text-button-destructive-fg not-disabled:hover:text-button-destructive-fg-hover border-button-destructive-border",
	ghost:
		"bg-button-ghost not-disabled:hover:bg-button-ghost-hover text-button-ghost-fg not-disabled:hover:text-button-ghost-fg-hover border-button-ghost-border",
};

const sizes: Record<Size, string> = {
	sm: "h-8 px-3 text-[13px] border-(length:--button-border-width) [&>svg]:size-4",
	md: "h-9 px-3.5 text-sm border-(length:--button-border-width) [&>svg]:size-4.5",
	// The main action of a screen, like Launch
	lg: "h-(--button-lg-height) px-(--button-lg-padding) text-(length:--button-lg-text) border-(length:--button-lg-border-width) [&>svg]:size-5",
	icon: "size-9 border-(length:--button-border-width) [&>svg]:size-4.5",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
	variant?: Variant;
	size?: Size;
}

/** A button's classes, for a link that should look like one. */
const buttonClass = (
	variant: Variant = "secondary",
	size: Size = "md",
	className = "",
) => `${base} ${variants[variant]} ${sizes[size]} ${className}`;

const Button = ({
	variant = "secondary",
	size = "md",
	className = "",
	type = "button",
	...props
}: ButtonProps) => (
	<button
		type={type}
		className={buttonClass(variant, size, className)}
		{...props}
	/>
);

export { buttonClass };
export default Button;
