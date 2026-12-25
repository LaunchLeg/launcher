import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import useController from "#components/shell/controller.js";
import useCutText from "#components/shell/cutText.js";
import { useErrors } from "#lib/core/hooks.js";
import { DownloadNewsReader } from "#lib/download/news.js";
import { waitingText } from "#lib/download/waiting.js";
import {
	changeInterfaceSize,
	currentInterfaceSize,
	sizeForKey,
} from "#lib/settings/interfaceSize.js";
import {
	announce,
	getAnnouncements,
	subscribeAnnouncements,
} from "#lib/system/announce.js";

/** Moves focus to the page's heading, from where Tab goes on into the page. */
const focusContent = () => {
	const main = document.querySelector("main");
	const target = main?.querySelector("h1") ?? main;
	if (!target) return;
	target.tabIndex = -1;
	target.focus({ preventScroll: true });
};

/**
 * Every page brings its own sidebar, so the link that opened a page is often
 * gone with the page before it, and focus with it: it goes on from the new
 * page's heading then, which also has a screen reader name the page.
 */
const usePageFocus = () => {
	const [location] = useLocation();
	const shown = useRef(location);

	useEffect(() => {
		if (shown.current === location) return;
		shown.current = location;
		// After the page is there, and what it focuses itself
		const frame = requestAnimationFrame(() => {
			const focused = document.activeElement;
			if (focused && focused !== document.body) return;
			if (!document.querySelector("dialog:modal")) focusContent();
		});
		return () => cancelAnimationFrame(frame);
	}, [location]);
};

/** Ctrl with +, - and 0 change the interface size, as in a browser. */
const useSizeKeys = () => {
	const t = useTranslations();
	const { showError } = useErrors();

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const size = sizeForKey(event, currentInterfaceSize());
			if (size === undefined) return;
			event.preventDefault();
			changeInterfaceSize(size)
				.then(() => announce(t("a11y.interface_size", { size })))
				.catch(showError);
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [t, showError]);
};

/** Tells when a game's download starts, and when it waits for the user. */
const useDownloadNews = () => {
	const t = useTranslations();
	const { downloadState } = useDownload();
	const { entries } = useLibrary();
	const [reader] = useState(() => new DownloadNewsReader());

	useEffect(() => {
		for (const { installDir, instanceId, waitingOn } of reader.read(
			downloadState,
		)) {
			const game =
				entries.find((entry) => entry.installPath === installDir)?.appName ??
				instanceId;
			announce(
				waitingOn
					? `${game}: ${waitingText(t, waitingOn)}`
					: t("a11y.download_started", { game }),
			);
		}
	}, [reader, downloadState, entries, t]);
};

/**
 * What helps every page be used without a mouse or without seeing it: the
 * link past the sidebar, focus after a page change, the interface size keys,
 * tooltips for texts cut to fit,
 * controllers, and the region screen readers read announcements from.
 */
const Accessibility = () => {
	const t = useTranslations();
	const announcements = useSyncExternalStore(
		subscribeAnnouncements,
		getAnnouncements,
	);
	usePageFocus();
	useSizeKeys();
	useCutText();
	useDownloadNews();
	useController();

	return (
		<>
			<button
				type="button"
				data-controller-skip
				onClick={focusContent}
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-button focus:border focus:border-line-field focus:bg-raised focus:px-3 focus:py-2 focus:font-body focus:text-[13px] focus:text-fg-strong focus:shadow-(--shadow-menu) focus:outline-2 focus:outline-focus"
			>
				{t("a11y.skip")}
			</button>
			<div role="status" className="sr-only">
				{announcements.map(({ id, text }) => (
					<p key={id}>{text}</p>
				))}
			</div>
		</>
	);
};

export default Accessibility;
