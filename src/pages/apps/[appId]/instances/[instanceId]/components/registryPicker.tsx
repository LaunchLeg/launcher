import { useTranslations } from "use-intl";
import { Link, useLocation } from "wouter";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import {
	fullscreenHref,
	useInFullscreen,
} from "#components/shell/fullscreen.js";
import { gameHref } from "#components/shell/games.js";
import Choices, { tileEdge } from "#components/ui/choices.js";
import { closeDialog } from "#components/ui/dialog.js";
import { bytesToSize } from "#lib/core/utils.js";
import { instanceProviders } from "#lib/download/providers.js";
import {
	hostOsName,
	hostVariants,
	openingInstance,
} from "#lib/instance/variants.js";
import type { GameOffer } from "#lib/library/groups.js";
import { shownVersion } from "#lib/library/renamed.js";
import knownSize from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";

/*
 * Which registry's app for the game is open, when several have it. Picking
 * another opens that one's page: each has its own versions, settings and
 * install, and nothing moves between them.
 */

interface RegistryPickerProps {
	// The app whose page is open, and every registry's app for the game
	appId: string;
	offers: GameOffer[];
}

// The app whose page should open its download dialog: the registry was
// switched in the dialog of the one before. Only for the page that opens now,
// not a later visit, when the user left before its dialog could open.
const REQUEST_MS = 5000;
let downloadRequest: { appId: string; at: number } | undefined;

const isDownloadRequested = (appId: string) =>
	downloadRequest?.appId === appId &&
	Date.now() - downloadRequest.at < REQUEST_MS;
const clearDownloadRequest = () => {
	downloadRequest = undefined;
};

/** Has the app's page open its download dialog once it is there. */
const requestDownload = (appId: string) => {
	downloadRequest = { appId, at: Date.now() };
};

const useOffers = (offers: GameOffer[]) => {
	const t = useTranslations();
	const { byApp, downloads, isInstalled } = useLibraryGames();
	const inFullscreen = useInFullscreen();
	const title = offers[0]?.app.name;
	return offers.map((offer) => {
		const { app } = offer;
		const game = byApp.get(app.id);
		const opening = openingInstance(app);
		const tag = game?.instanceId ?? opening?.version;
		const installed = !!game && isInstalled(app.id);
		const playable =
			!!game || (!!opening && hostVariants(app, opening).length > 0);
		const version = app.instances.find((instance) => instance.version === tag);
		// The version its page opens on, and what is there of it
		const hint = [
			version && t("version.label", { version: shownVersion(version) }),
			downloads.has(app.id)
				? downloads.get(app.id)?.moving
					? t("version.status.moving")
					: t("version.status.downloading")
				: installed
					? t("library.status.installed")
					: !playable && t("version.unavailable", { os: hostOsName() }),
		]
			.filter(Boolean)
			.join(" · ");
		const size =
			version &&
			!installed &&
			knownSize(version, hostVariants(app, version)[0], {});
		// What tells the registries' copies apart: how a game is called here
		// when not as in the first of them, its size and where it comes from
		const details = [
			app.name !== title && app.name,
			size && bytesToSize(size.bytes),
			version &&
				instanceProviders(version)
					.map((provider) => t(`version.registry.source.${provider}`))
					.join(" / "),
		]
			.filter(Boolean)
			.join(" · ");
		return {
			id: app.id,
			details,
			name: offer.registryName,
			href:
				inFullscreen && tag ? fullscreenHref(app.id, tag) : gameHref(app, game),
			hint,
			playable,
			// Nothing of it is there or on its way yet
			toDownload: !installed && !downloads.has(app.id),
		};
	});
};

/**
 * The registries on the game's page, as links to each one's page. With this
 * one's copy installed there is nothing left to choose, only to see.
 */
const RegistryPicker = ({
	appId,
	offers,
	installed,
}: RegistryPickerProps & { installed: boolean }) => {
	const t = useTranslations();
	const choices = useOffers(offers);
	const label = t(
		installed ? "version.registry.label" : "version.registry.choose",
		{ count: offers.length },
	);
	return (
		<nav aria-label={label} className="mt-1 flex flex-col gap-2">
			<span className="text-sm font-medium text-fg">{label}</span>
			<div className="flex flex-row flex-wrap gap-2">
				{choices.map(({ id, name, href, hint, details }) => {
					const open = id === appId;
					return (
						<Link
							key={id}
							to={href}
							aria-current={open ? "true" : undefined}
							className={`flex max-w-72 min-w-44 flex-row items-start gap-2.5 rounded-field border px-3 py-2 shadow-(--shadow-overlay) transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${tileEdge(open)} ${open ? "bg-raised" : "bg-surface/90 hover:bg-raised"}`}
						>
							<span
								data-checked={open || undefined}
								className="choice-mark mt-0.5 size-4 shrink-0"
							/>
							<span className="flex min-w-0 flex-col">
								<span className="truncate text-sm leading-5 font-medium text-fg">
									{name}
								</span>
								<span className="truncate text-xs leading-4.5 text-fg-subtle tabular-nums">
									{hint}
								</span>
								{details && (
									<span
										title={details}
										className="truncate text-xs leading-4.5 text-fg-subtle tabular-nums"
									>
										{details}
									</span>
								)}
							</span>
						</Link>
					);
				})}
			</div>
		</nav>
	);
};

/**
 * The same choice in the download dialog. Another registry's page opens with
 * its own dialog, unless its copy is installed already.
 */
const RegistryChoice = ({ appId, offers }: RegistryPickerProps) => {
	const t = useTranslations();
	const [, setLocation] = useLocation();
	const choices = useOffers(offers);
	return (
		<Choices
			legend={t("version.registry.choose", { count: offers.length })}
			value={appId}
			options={choices.map(({ id, name, hint, details, playable }) => ({
				value: id,
				label: name,
				hint: [hint, details].filter(Boolean).join(" · "),
				disabled: !playable,
			}))}
			onChange={(id) => {
				const picked = choices.find((choice) => choice.id === id);
				if (!picked) return;
				downloadRequest = picked.toDownload
					? { appId: id, at: Date.now() }
					: undefined;
				closeDialog("download-dialog");
				// In place of this page: going back leaves the game
				setLocation(picked.href, { replace: true });
			}}
		/>
	);
};

export {
	clearDownloadRequest,
	isDownloadRequested,
	RegistryChoice,
	RegistryPicker,
	requestDownload,
};
