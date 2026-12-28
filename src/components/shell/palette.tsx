import {
	RiAddLine,
	RiArrowRightUpLine,
	RiCompass3Line,
	RiDownload2Line,
	RiFolderOpenLine,
	RiFullscreenLine,
	RiGamepadLine,
	RiPauseLine,
	RiPlayLine,
	RiRefreshLine,
	RiSearchLine,
	RiSettings3Line,
	RiToolsLine,
} from "@remixicon/react";
import { platform } from "@tauri-apps/plugin-os";
import {
	type ComponentType,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import { openOwnGame } from "#components/dialogs/ownGame.js";
import { canPause } from "#components/download/state.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useDeepLinks } from "#components/providers/links.js";
import {
	useProvidersInUse,
	useRegistry,
} from "#components/providers/registry.js";
import { useUpdates } from "#components/providers/updates.js";
import { goToLabel } from "#components/settings/goTo.js";
import { FULLSCREEN, hasFullscreen } from "#components/shell/fullscreen.js";
import { gameHref } from "#components/shell/games.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { compareNames } from "#lib/library/catalog.js";
import { canAddGames } from "#lib/library/own.js";
import { findItems, type PaletteItem } from "#lib/library/palette.js";
import { SETTINGS, type Setting } from "#lib/settings/index.js";
import { openPath } from "#lib/system/open.js";
import { isPending } from "#schema/download.js";

const DIALOG_ID = "command-palette";
const OPEN_EVENT = "launcher:palette";

/** Opens it, for a button that does. */
const openPalette = () => window.dispatchEvent(new Event(OPEN_EVENT));

interface Command extends PaletteItem {
	icon: ComponentType<{ className?: string }>;
	run: () => unknown;
}

/** Everything there is to do right now, the likeliest first. */
const useCommands = (): Command[] => {
	const t = useTranslations();
	const [, navigate] = useLocation();
	const { requestLaunch } = useDeepLinks();
	const { getEntry } = useLibrary();
	const { games: listed, tools: registryTools, refresh } = useRegistry();
	const providers = useProvidersInUse();
	const { games, tools, byApp, downloads, isPlaying, isInstalled } =
		useLibraryGames();
	const { downloadState, isPaused, pauseAll, resumeAll } = useDownload();
	const { updates, updateAll } = useUpdates();

	const go = (href: string) => () => navigate(href);
	const owned = [...games, ...tools].sort(
		(a, b) =>
			(b.lastLaunched ?? -1) - (a.lastLaunched ?? -1) ||
			compareNames(a.app.name, b.app.name),
	);
	const pending = downloadState.filter(isPending);

	// What some settings are only there with
	const shown: Record<NonNullable<Setting["needs"]>, boolean> = {
		steam: providers.has("steam"),
		torrent: providers.has("torrent"),
		linux: platform() === "linux",
		discord: !!BRAND.discord,
		error_reports: !!BRAND.errorReports,
		updater: !!BRAND.updater,
		nightly: !!BRAND.nightly,
		fullscreen: hasFullscreen,
	};

	return [
		...owned.flatMap(({ app, instanceId }): Command[] => {
			const { id, name } = app;
			const entry = getEntry(id, instanceId);
			const installed = isInstalled(id, instanceId);
			const settings = `~/apps/${id}/instances/${instanceId}/settings`;
			return [
				...(installed && !isPlaying(id) && !downloads.has(id)
					? [
							{
								id: `launch|${id}`,
								label: t("palette.launch", { name }),
								verb: t("version.launch"),
								name,
								icon: RiPlayLine,
								run: () => requestLaunch(id, instanceId),
							},
						]
					: []),
				{
					id: `open|${id}`,
					label: name,
					name,
					searched: true,
					icon: RiArrowRightUpLine,
					run: go(gameHref(app, byApp.get(id))),
				},
				...(entry && installed
					? [
							{
								id: `folder|${id}`,
								label: t("palette.folder", { name }),
								verb: t("menu.open_folder"),
								name,
								searched: true,
								icon: RiFolderOpenLine,
								run: () => openPath(entry.installPath),
							},
						]
					: []),
				...(entry
					? [
							{
								id: `settings|${id}`,
								label: t("palette.settings", { name }),
								verb: t("version.actions.settings"),
								name,
								searched: true,
								icon: RiSettings3Line,
								run: go(settings),
							},
						]
					: []),
			];
		}),
		...(canPause(pending.filter((item) => !isPaused(item.installDir)))
			? [
					{
						id: "pause",
						label: t("palette.pause"),
						icon: RiPauseLine,
						run: pauseAll,
					},
				]
			: []),
		...(pending.some((item) => isPaused(item.installDir))
			? [
					{
						id: "resume",
						label: t("palette.resume"),
						icon: RiPlayLine,
						run: resumeAll,
					},
				]
			: []),
		...(updates.length
			? [
					{
						id: "update",
						label: t("palette.update_all"),
						icon: RiRefreshLine,
						run: updateAll,
					},
				]
			: []),
		...(BRAND.layout === "library"
			? [
					{
						id: "library",
						label: t("nav.library"),
						icon: RiGamepadLine,
						run: go("~/library"),
					},
					{
						id: "browse",
						label: t("nav.browse"),
						icon: RiCompass3Line,
						run: go("~/browse"),
					},
					{
						id: "fullscreen",
						label: t("fullscreen.enter"),
						icon: RiFullscreenLine,
						run: go(`~${FULLSCREEN}`),
					},
				]
			: []),
		...(registryTools.length
			? [
					{
						id: "tools",
						label: t("tools.title"),
						icon: RiToolsLine,
						run: go("~/tools"),
					},
				]
			: []),
		{
			id: "downloads",
			label: t("settings.tabs.downloads"),
			icon: RiDownload2Line,
			run: go("~/settings/downloads"),
		},
		{
			id: "launcher",
			label: t("settings.tabs.launcher"),
			icon: RiSettings3Line,
			run: go("~/settings/launcher"),
		},
		...(canAddGames
			? [
					{
						id: "own",
						label: t("library.own.title"),
						icon: RiAddLine,
						run: () => openOwnGame(),
					},
				]
			: []),
		{
			id: "check",
			label: t("palette.check"),
			icon: RiRefreshLine,
			run: () => refresh(),
		},
		// The games to install
		...listed
			.filter((app) => !byApp.has(app.id))
			.map((app) => ({
				id: `open|${app.id}`,
				label: app.name,
				name: app.name,
				searched: true,
				icon: RiArrowRightUpLine,
				run: go(gameHref(app, undefined)),
			})),
		...SETTINGS.filter(({ needs }) => !needs || shown[needs]).map(
			({ label, group, page }) => ({
				id: `setting|${label}`,
				label: t(label),
				group: group && t(group),
				searched: true,
				icon: RiSettings3Line,
				run: () => {
					navigate(`~/settings/${page}`);
					goToLabel(t(label));
				},
			}),
		),
	];
};

/** The field and what it finds; typing in it doesn't list the commands again. */
const PaletteSearch = ({ commands }: { commands: Command[] }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const listId = useId();
	const list = useRef<HTMLDivElement>(null);
	const [query, setQuery] = useState("");
	const [active, setActive] = useState(0);
	const found = useMemo(() => findItems(commands, query), [commands, query]);
	const at = Math.min(active, found.length - 1);

	// biome-ignore lint/correctness/useExhaustiveDependencies: keeps the marked one in sight
	useLayoutEffect(() => {
		list.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest" });
	}, [at, query]);

	const pick = async (command: Command) => {
		closeDialog(DIALOG_ID);
		try {
			await command.run();
		} catch (err) {
			await showError(err);
		}
	};

	return (
		<>
			<div className="pr-10">
				<TextInput
					type="search"
					role="combobox"
					aria-expanded="true"
					aria-controls={listId}
					aria-activedescendant={found[at] && `${listId}-${at}`}
					autoComplete="off"
					icon={<RiSearchLine />}
					placeholder={t("palette.placeholder")}
					aria-label={t("palette.title")}
					value={query}
					onChange={(event) => {
						setQuery(event.target.value);
						setActive(0);
					}}
					onKeyDown={(event) => {
						const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
						if (step && found.length) {
							event.preventDefault();
							setActive((at + step + found.length) % found.length);
						} else if (
							event.key === "Enter" &&
							found[at] &&
							// Picking a word of an input method, not a result
							!event.nativeEvent.isComposing
						) {
							event.preventDefault();
							pick(found[at]);
						}
					}}
				/>
			</div>
			{/* Always as tall, so the field stays in place while typing */}
			<div className="h-[min(24rem,60dvh)] overflow-y-auto">
				<div
					ref={list}
					id={listId}
					role="listbox"
					aria-label={t("palette.title")}
					className="flex flex-col"
				>
					{found.map((command, index) => (
						// The field keeps the focus and the keys
						// biome-ignore lint/a11y/useKeyWithClickEvents: the field handles them
						<div
							key={command.id}
							id={`${listId}-${index}`}
							role="option"
							aria-selected={index === at}
							tabIndex={-1}
							onPointerMove={() => setActive(index)}
							onClick={() => pick(command)}
							className={`flex min-h-10 shrink-0 cursor-pointer flex-row items-center gap-3 rounded-menu-item px-2.5 text-[13px] ${index === at ? "bg-tint-hover text-fg-strong" : "text-fg-soft"}`}
						>
							<command.icon className="size-4.5 shrink-0 text-fg-subtle" />
							<span className="min-w-0 grow truncate">{command.label}</span>
							{command.group && (
								<span className="shrink-0 text-xs text-fg-subtle">
									{command.group}
								</span>
							)}
						</div>
					))}
				</div>
				{found.length === 0 && (
					<p role="status" className="px-1.5 pb-1.5 text-[13px] text-fg-subtle">
						{t("palette.empty", { query: query.trim() })}
					</p>
				)}
			</div>
		</>
	);
};

const PaletteContent = () => <PaletteSearch commands={useCommands()} />;

/**
 * Ctrl K: one search over the games, what can be done with them, the
 * launcher's commands and its settings. Enter does the first.
 */
const Palette = () => {
	const [open, setOpen] = useState(false);

	useEffect(() => {
		const show = () => {
			// Another dialog keeps the keyboard
			if (document.querySelector("dialog[open]")) return;
			// Rendered first, so it opens with the cursor in its field
			flushSync(() => setOpen(true));
			openDialog(DIALOG_ID);
		};
		const onKey = (event: KeyboardEvent) => {
			if (
				!(event.ctrlKey || event.metaKey) ||
				event.altKey ||
				event.shiftKey ||
				event.key.toLowerCase() !== "k"
			)
				return;
			event.preventDefault();
			show();
		};
		document.addEventListener("keydown", onKey);
		window.addEventListener(OPEN_EVENT, show);
		return () => {
			document.removeEventListener("keydown", onKey);
			window.removeEventListener(OPEN_EVENT, show);
		};
	}, []);

	return (
		<Dialog
			id={DIALOG_ID}
			width="md"
			contentClassName="flex flex-col gap-2"
			onClose={() => setOpen(false)}
		>
			{open && <PaletteContent />}
		</Dialog>
	);
};

export { openPalette };
export default Palette;
