import { useState } from "react";

// Wider than this, a logo is no icon but the game's name written out
const WIDEST = 1.25;

interface AppLogoProps {
	src?: string;
	// The app's cover, cut to a square in place of a logo too wide to read
	cover?: string;
	// The app's name: its first letter stands in when the logo can't load
	name: string;
	className?: string;
	// A hairline around the stand-in; off where the logo has its own ring
	framed?: boolean;
}

/**
 * An app's logo, or its initial on a tile when the registry gives none or
 * the image fails to load. The letter scales with the tile.
 */
const AppLogo = ({
	src: logo,
	cover,
	name,
	className = "",
	framed = true,
}: AppLogoProps) => {
	// The address that failed, so another logo in its place is tried again
	const [failed, setFailed] = useState<string>();
	const [wide, setWide] = useState<string>();
	const src = cover && wide === logo && failed !== cover ? cover : logo;
	if (!src || failed === src)
		return (
			<span
				aria-hidden
				className={`@container flex shrink-0 items-center justify-center rounded-logo bg-raised ${framed ? "ring-1 ring-line ring-inset" : ""} ${className}`}
			>
				<span className="text-[45cqi] leading-none font-medium text-fg-muted">
					{[...name.trim()][0]?.toUpperCase()}
				</span>
			</span>
		);
	return (
		<img
			src={src}
			alt=""
			loading="lazy"
			decoding="async"
			onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
				if (src === logo && naturalWidth > naturalHeight * WIDEST)
					setWide(logo);
			}}
			onError={() => setFailed(src)}
			className={`shrink-0 rounded-logo object-cover ${className}`}
		/>
	);
};

export default AppLogo;
