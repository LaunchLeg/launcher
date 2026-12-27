import { cssUrl } from "#lib/core/css.js";
import type { PadStyle } from "#lib/system/gamepad.js";

const images = import.meta.glob<string>("../../assets/buttons/*.svg", {
	eager: true,
	import: "default",
	query: "?url",
});

interface Icon {
	file: string;
	// Has colours of its own, instead of the theme's text colour
	coloured?: boolean;
}

// By what HINT_KEYS calls them
const PAD_ICONS: Record<PadStyle, Partial<Record<string, Icon>>> = {
	xbox: {
		A: { file: "xbox-a", coloured: true },
		B: { file: "xbox-b", coloured: true },
		Y: { file: "xbox-y", coloured: true },
		LB: { file: "xbox-lb" },
		RB: { file: "xbox-rb" },
	},
	playstation: {
		"\u2715": { file: "playstation-cross", coloured: true },
		"\u25cb": { file: "playstation-circle", coloured: true },
		"\u25b3": { file: "playstation-triangle", coloured: true },
		L1: { file: "playstation-l1" },
		R1: { file: "playstation-r1" },
	},
	nintendo: {
		A: { file: "nintendo-a" },
		B: { file: "nintendo-b" },
		X: { file: "nintendo-x" },
		L: { file: "nintendo-l" },
		R: { file: "nintendo-r" },
	},
};

const KEY_ICONS: Partial<Record<string, Icon>> = {
	Enter: { file: "key-enter" },
	Esc: { file: "key-escape" },
	Q: { file: "key-q" },
	E: { file: "key-e" },
	M: { file: "key-m" },
	"/": { file: "key-slash" },
};

interface ButtonIconProps {
	// What is written on it
	name: string;
	// The controller it is on; a keyboard's key without one
	pad?: PadStyle;
}

/** A controller's button or a key, drawn as it looks. */
const ButtonIcon = ({ name, pad }: ButtonIconProps) => {
	const icon = (pad ? PAD_ICONS[pad] : KEY_ICONS)[name];
	const image = icon && images[`../../assets/buttons/${icon.file}.svg`];
	if (!image) return <kbd className="font-body font-semibold">{name}</kbd>;
	return (
		// The drawings have an eighth of space around them
		<kbd className="-mx-1 inline-flex size-11 shrink-0">
			<span
				aria-hidden="true"
				className={`size-full ${icon.coloured ? "bg-contain" : "bg-fg-strong mask-contain"}`}
				style={{
					[icon.coloured ? "backgroundImage" : "maskImage"]: cssUrl(image),
				}}
			/>
			<span className="sr-only">{name}</span>
		</kbd>
	);
};

export default ButtonIcon;
