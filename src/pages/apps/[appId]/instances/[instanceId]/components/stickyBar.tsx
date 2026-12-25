import { type ReactNode, type RefObject, useEffect, useState } from "react";
import AppLogo from "#components/ui/logo.js";
import type { AppDetails } from "#schema/registry.js";

interface StickyBarProps {
	app: AppDetails;
	// The name and buttons it stands in for once they are scrolled away
	dock: RefObject<HTMLElement | null>;
	// The same buttons
	children: ReactNode;
}

/** The game's name and buttons, over the page while it is scrolled down. */
const StickyBar = ({ app, dock, children }: StickyBarProps) => {
	const [shown, setShown] = useState(false);
	useEffect(() => {
		if (!dock.current) return;
		const observer = new IntersectionObserver(([seen]) =>
			setShown(!seen.isIntersecting),
		);
		observer.observe(dock.current);
		return () => observer.disconnect();
	}, [dock]);
	if (!shown) return null;

	return (
		<div className="absolute inset-x-0 top-0 z-10 flex flex-row items-center justify-between gap-4 border-b border-line-overlay bg-surface px-6 py-2 [--button-lg-height:2.25rem] [--button-lg-padding:0.875rem] [--button-lg-text:0.875rem]">
			<span className="flex min-w-0 flex-row items-center gap-2.5">
				<AppLogo
					src={app.assets.logo}
					cover={app.assets.card}
					name={app.name}
					className="size-7"
				/>
				<span className="truncate text-sm font-medium text-fg-strong">
					{app.name}
				</span>
			</span>
			{children}
		</div>
	);
};

export default StickyBar;
