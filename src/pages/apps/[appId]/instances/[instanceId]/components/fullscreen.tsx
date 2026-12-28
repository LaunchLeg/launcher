import { type ReactNode, useEffect, useRef } from "react";
import { useTranslations } from "use-intl";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { FullscreenFrame } from "#components/shell/fullscreen.js";
import { usePlayTime, useTimeAgo } from "#components/shell/games.js";
import { bytesToSize } from "#lib/core/utils.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { GameOffer } from "#lib/library/groups.js";
import { shownVersion } from "#lib/library/renamed.js";
import FullscreenVersions from "#pages/apps/[appId]/instances/[instanceId]/components/fullscreenVersions.js";

// Not the ones beside it, such as Cancel
const MAIN_BUTTON = "button:not(:disabled, [data-aside])";

interface FullscreenGameProps extends LaunchTarget {
	installed: boolean;
	updateAvailable: boolean;
	// What there is to download, in bytes, when it is known
	size: number | undefined;
	offers: GameOffer[];
	// Its main button, and the download next to it
	actions: ReactNode;
	progress: ReactNode;
	dialogs: ReactNode;
}

/**
 * A game's page in the full screen view: its name and one main button. The
 * versions to change to are behind a smaller one, so an installed game is there
 * to be played first.
 */
const FullscreenGame = ({
	appId,
	instanceId,
	appData,
	instanceData,
	installed,
	updateAvailable,
	size,
	offers,
	actions,
	progress,
	dialogs,
}: FullscreenGameProps) => {
	const t = useTranslations();
	const timeAgo = useTimeAgo();
	const playTime = usePlayTime();
	const { byApp } = useLibraryGames();
	const game = byApp.get(appId);
	const version =
		instanceData.name && instanceData.name !== appData.name
			? instanceData.name
			: t("version.label", { version: shownVersion(instanceData) });
	const registry =
		offers.length > 1 &&
		offers.find(({ app }) => app.id === appId)?.registryName;
	const source = registry && t("version.registry.current", { name: registry });
	const facts = installed
		? [
				playTime(game?.playedSeconds),
				game?.lastLaunched
					? t("library.played", { when: timeAgo(game.lastLaunched) })
					: t("library.never_played"),
				version,
				source,
			]
		: [
				version,
				source,
				// The download says how much there is
				!progress && size && bytesToSize(size),
				appData.developer,
			];
	const description = (
		instanceData.description ??
		appData.description ??
		""
	).trim();
	const dock = useRef<HTMLDivElement>(null);
	// The button changes with what the game is doing: whichever there is has
	// the focus, so one press of the controller is enough
	useEffect(() => {
		const box = dock.current;
		if (!box) return;
		const focusButton = () => {
			const focused = document.activeElement;
			if (
				document.querySelector("dialog[open]") ||
				(focused instanceof HTMLElement &&
					focused.tabIndex >= 0 &&
					focused !== document.body &&
					// Nor what a dialog closed with
					!focused.matches(":disabled, dialog:not([open]) *"))
			)
				return;
			// Launch before what a download next to it has
			(
				box.querySelector<HTMLElement>(`[data-focus-first] ${MAIN_BUTTON}`) ??
				box.querySelector<HTMLElement>(MAIN_BUTTON)
			)?.focus({ preventScroll: true });
		};
		focusButton();
		const changes = new MutationObserver(focusButton);
		changes.observe(box, {
			childList: true,
			subtree: true,
			attributeFilter: ["disabled"],
		});
		// A new page's heading gets it when nothing has it yet (accessibility)
		box.addEventListener("focusin", focusButton);
		return () => {
			changes.disconnect();
			box.removeEventListener("focusin", focusButton);
		};
	}, []);

	// Another version picked is a page to act on, not to go on picking from
	// biome-ignore lint/correctness/useExhaustiveDependencies: when the version changes
	useEffect(() => {
		if (document.activeElement?.matches("[data-aside]"))
			dock.current
				?.querySelector<HTMLElement>(MAIN_BUTTON)
				?.focus({ preventScroll: true });
	}, [instanceId]);

	return (
		<FullscreenFrame
			background={instanceData.assets?.background ?? appData.assets.background}
			action={t("fullscreen.press")}
			inGame
		>
			{dialogs}
			<div
				ref={dock}
				className="mt-auto flex w-full max-w-4xl flex-col items-start gap-8 px-12 pt-8 pb-14"
			>
				<div className="flex flex-col gap-3">
					<h1 className="type-heading line-clamp-2 text-6xl leading-tight text-fg-strong">
						{appData.name}
					</h1>
					<p className="text-lg text-fg-soft tabular-nums">
						{facts.filter(Boolean).join(" · ")}
						{installed && updateAvailable && (
							<span className="text-highlight">
								{` · ${t("version.update_available")}`}
							</span>
						)}
					</p>
					{!installed && !progress && description && (
						<p className="line-clamp-3 max-w-prose text-lg text-fg-muted">
							{description}
						</p>
					)}
				</div>
				{progress}
				<div className="flex flex-row flex-wrap items-center gap-4 empty:hidden">
					<div className="[zoom:1.5] empty:hidden">{actions}</div>
					{!progress && (
						<FullscreenVersions
							appId={appId}
							instanceId={instanceId}
							appData={appData}
							instanceData={instanceData}
							offers={offers}
						/>
					)}
				</div>
			</div>
		</FullscreenFrame>
	);
};

export default FullscreenGame;
