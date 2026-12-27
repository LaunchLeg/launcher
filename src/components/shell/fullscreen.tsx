import {
	RiArrowLeftLine,
	RiFullscreenExitLine,
	RiSettings3Line,
} from "@remixicon/react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { type ReactNode, type Ref, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Link, useLocation } from "wouter";
import FullscreenRows, {
	useFullscreenSettings,
} from "#components/settings/fullscreen.js";
import ButtonIcon from "#components/shell/buttonIcon.js";
import { useArrowKeys, useLastInput } from "#components/shell/controller.js";
import { buttonClass } from "#components/ui/button.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import BRAND from "#lib/core/brand.js";
import { cssUrl } from "#lib/core/css.js";
import { HINT_KEYS, padStyle } from "#lib/system/gamepad.js";

/*
 * The view for a couch: the whole screen, made for a controller. Its pages
 * (pages/fullscreen, and a game's own page inside FullscreenFrame) are at
 * /fullscreen; the window fills the screen for as long as one is open.
 */

const FULLSCREEN = "/fullscreen";

// It shows the library, which the other layouts go without
const hasFullscreen = BRAND.layout === "library";

const isFullscreen = (location: string) =>
	location === FULLSCREEN || location.startsWith(`${FULLSCREEN}/`);

/** Whether the page is in the view, so what it opens stays there. */
const useInFullscreen = () => isFullscreen(useLocation()[0]);

/** A game's page in the view. */
const fullscreenHref = (appId: string, instanceId: string) =>
	`~${FULLSCREEN}/${encodeURIComponent(appId)}/${encodeURIComponent(instanceId)}`;

/** Fills the screen while a page of it is open; F11 opens and leaves it. */
const FullscreenWindow = () => {
	const [location, navigate] = useLocation();
	const on = isFullscreen(location);

	useEffect(() => {
		if (!on) return;
		const launcher = getCurrentWindow();
		const fill = (full: boolean) =>
			launcher
				.setFullscreen(full)
				.catch((err) => console.warn("Filling the screen failed:", err));
		let left = false;
		let filled = false;
		// Started in the tray, the window stays hidden until it is opened
		const enter = async () => {
			const visible = await launcher.isVisible().catch(() => true);
			if (left || filled || visible === false) return;
			filled = true;
			fill(true);
		};
		enter();
		window.addEventListener("focus", enter);
		return () => {
			left = true;
			window.removeEventListener("focus", enter);
			if (filled) fill(false);
		};
	}, [on]);
	useEffect(() => {
		if (!hasFullscreen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			// A dialog has to be answered where it is
			if (event.key !== "F11" || document.querySelector("dialog[open]")) return;
			event.preventDefault();
			if (!event.repeat) navigate(on ? "/library" : FULLSCREEN);
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [on, navigate]);
	return null;
};

/** The style of the buttons, of the controller picked or connected. */
const usePadStyle = () => {
	const { buttons } = useFullscreenSettings();
	const [connected, setConnected] = useState(() => padStyle());
	useEffect(() => {
		const read = () => setConnected(padStyle());
		window.addEventListener("gamepadconnected", read);
		window.addEventListener("gamepaddisconnected", read);
		return () => {
			window.removeEventListener("gamepadconnected", read);
			window.removeEventListener("gamepaddisconnected", read);
		};
	}, []);
	return buttons === "auto" ? connected : buttons;
};

const HEAD_ICON = "size-11! text-fg! [&>svg]:size-5!";

const SETTINGS_DIALOG = "fullscreen-settings-dialog";

interface FullscreenFrameProps {
	// The picture behind it
	background?: string;
	// The top row, before the settings
	head?: ReactNode;
	// What the confirm button does here
	action: string;
	// What the bumpers change here, if anything
	sections?: string;
	// Whether "/" goes to a search box
	search?: boolean;
	// A game's page goes back to the list, and the list leaves
	inGame?: boolean;
	scrollRef?: Ref<HTMLDivElement>;
	onScroll?: (top: number) => void;
	children: ReactNode;
}

/**
 * A page of the full screen view, with what the buttons do at its bottom: the
 * controller's or the keyboard's, by which was used last, and both until one is.
 */
const FullscreenFrame = ({
	background,
	head,
	action,
	sections,
	search = false,
	inGame = false,
	scrollRef,
	onScroll,
	children,
}: FullscreenFrameProps) => {
	const t = useTranslations();
	const style = usePadStyle();
	const keys = HINT_KEYS[style];
	const input = useLastInput();
	useArrowKeys();

	const hints: { pad: readonly string[]; keys: string[]; label: string }[] = [
		{ pad: [keys.confirm], keys: ["Enter"], label: action },
		{
			pad: [keys.back],
			keys: ["Esc"],
			label: t(inGame ? "fullscreen.back" : "fullscreen.leave"),
		},
		...(sections
			? [{ pad: keys.sections, keys: ["Q", "E"], label: sections }]
			: []),
		{ pad: [keys.menu], keys: ["M"], label: t("version.actions.settings") },
		...(search
			? [{ pad: [], keys: ["/"], label: t("fullscreen.search") }]
			: []),
	];
	return (
		<main
			data-fullscreen
			className="relative flex h-screen flex-col overflow-hidden bg-canvas bg-center bg-cover font-body text-fg-strong"
			style={{
				backgroundImage: background
					? `${cssUrl(background)}, var(--art-fallback)`
					: "var(--art-fallback)",
			}}
		>
			{inGame ? (
				// Dark only where there is text, so the art shows
				<div aria-hidden="true" className="pointer-events-none">
					<div className="absolute inset-x-0 top-0 h-1/3 bg-linear-to-b from-canvas/75 via-canvas/25 to-transparent" />
					<div className="absolute inset-0 bg-linear-to-r from-canvas/85 via-canvas/40 to-transparent" />
					<div className="absolute inset-x-0 bottom-0 h-3/4 bg-linear-to-t from-canvas/95 via-canvas/40 to-transparent" />
				</div>
			) : (
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-0 bg-canvas/85"
				/>
			)}
			<div
				ref={scrollRef}
				onScroll={(event) => onScroll?.(event.currentTarget.scrollTop)}
				className="@container relative flex min-h-0 grow flex-col overflow-y-auto [scrollbar-gutter:stable]"
			>
				{/* In what scrolls, so the way up from any cover leads here */}
				<div
					className={`sticky top-0 z-10 flex shrink-0 flex-row flex-wrap items-center gap-3 px-12 py-4 ${inGame ? "" : "bg-canvas"}`}
				>
					<div className="flex min-w-0 grow flex-row items-center gap-2">
						{inGame && (
							<Link
								to={`~${FULLSCREEN}`}
								data-back
								className={buttonClass("ghost", "lg", "-ml-7 text-fg!")}
							>
								<RiArrowLeftLine />
								{t("fullscreen.back")}
							</Link>
						)}
						{head}
					</div>
					{/* The icon, and not the button around it, ends where the page does */}
					<div className="-mr-3 flex shrink-0 flex-row items-center gap-1">
						<button
							type="button"
							data-menu
							onClick={() => openDialog(SETTINGS_DIALOG)}
							title={t("fullscreen.settings.title")}
							aria-label={t("fullscreen.settings.title")}
							className={buttonClass("ghost", "icon", HEAD_ICON)}
						>
							<RiSettings3Line />
						</button>
						<Link
							to="~/library"
							data-back={inGame ? undefined : ""}
							title={t("fullscreen.leave")}
							aria-label={t("fullscreen.leave")}
							className={buttonClass("ghost", "icon", HEAD_ICON)}
						>
							<RiFullscreenExitLine />
						</Link>
					</div>
				</div>
				{children}
			</div>
			<ul
				aria-label={t("fullscreen.hints")}
				className="relative flex shrink-0 flex-row flex-wrap gap-x-8 gap-y-2 border-t border-line bg-canvas/90 px-12 py-3 text-base text-fg-soft"
			>
				{hints
					.map(({ pad, keys, label }) => ({
						pad: input === "keyboard" ? [] : pad,
						keys: input === "controller" ? [] : keys,
						label,
					}))
					.filter(({ pad, keys }) => pad.length || keys.length)
					.map(({ pad, keys, label }) => (
						<li key={label} className="flex flex-row items-center gap-1.5">
							{pad.map((name) => (
								<ButtonIcon key={name} name={name} pad={style} />
							))}
							{keys.map((name) => (
								<ButtonIcon key={name} name={name} />
							))}
							<span className="pl-1">{label}</span>
						</li>
					))}
			</ul>
			<Dialog
				id={SETTINGS_DIALOG}
				title={t("fullscreen.settings.title")}
				width="md"
			>
				<div className="flex flex-col divide-y divide-line-soft">
					<FullscreenRows />
				</div>
			</Dialog>
		</main>
	);
};

export {
	FULLSCREEN,
	FullscreenFrame,
	FullscreenWindow,
	fullscreenHref,
	hasFullscreen,
	useInFullscreen,
};
