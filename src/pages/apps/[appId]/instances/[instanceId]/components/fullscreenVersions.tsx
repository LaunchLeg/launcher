import { RiArrowDownSLine, RiStackLine } from "@remixicon/react";
import { useRef } from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { fullscreenHref } from "#components/shell/fullscreen.js";
import { listedInstances } from "#components/shell/games.js";
import { buttonClass } from "#components/ui/button.js";
import { tileEdge } from "#components/ui/choices.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { bytesToSize } from "#lib/core/utils.js";
import { instanceProviders } from "#lib/download/providers.js";
import { hostOsName, hostVariants } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { GameOffer } from "#lib/library/groups.js";
import { shownVersion } from "#lib/library/renamed.js";
import knownSize from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

const VERSIONS_DIALOG = "versions-dialog";

interface FullscreenVersionsProps extends LaunchTarget {
	// Every registry's app for the game; none for one no registry has
	offers: GameOffer[];
}

/**
 * The game's versions in the full screen view, by registry, behind one button
 * next to the main one. Picking one opens its page. Nothing when there is no
 * other to pick.
 */
const FullscreenVersions = ({
	appId,
	instanceId,
	appData,
	offers,
}: FullscreenVersionsProps) => {
	const t = useTranslations();
	const { entries } = useLibrary();
	const { isInstalled } = useLibraryGames();
	const list = useRef<HTMLDivElement>(null);

	const sources = (
		offers.length
			? offers
			: [{ registryId: "", registryName: "", app: appData }]
	).map(({ app, registryId, registryName }) => ({
		app,
		key: registryId,
		name: registryName,
		versions: listedInstances(
			app,
			entries,
			app.id === appId ? instanceId : undefined,
		),
	}));
	if (sources.flatMap(({ versions }) => versions).length < 2) return null;

	const several = sources.length > 1;
	const hintOf = (app: AppDetails, instance: InstanceDetails) => {
		const variant = hostVariants(app, instance)[0];
		const there =
			entries.some(
				(entry) =>
					entry.appId === app.id && entry.instanceId === instance.version,
			) && isInstalled(app.id, instance.version);
		const size = !there && knownSize(instance, variant, {});
		return [
			instance.name &&
				instance.name !== app.name &&
				t("version.label", { version: shownVersion(instance) }),
			there
				? t("library.status.installed")
				: variant
					? size && bytesToSize(size.bytes)
					: t("version.unavailable", { os: hostOsName() }),
			!there &&
				instanceProviders(instance)
					.map((provider) => t(`version.registry.source.${provider}`))
					.join(" / "),
		]
			.filter(Boolean)
			.join(" · ");
	};

	const open = () => {
		openDialog(VERSIONS_DIALOG);
		// Where a controller or the arrows go on from
		const current = list.current?.querySelector<HTMLElement>("[aria-current]");
		current?.focus({ preventScroll: true });
		current?.scrollIntoView({ block: "center" });
	};

	return (
		<>
			<button
				type="button"
				data-aside
				onClick={open}
				className={buttonClass("secondary", "lg", "h-16! px-6! text-lg!")}
			>
				<RiStackLine />
				{t("fullscreen.versions.change")}
				<RiArrowDownSLine />
			</button>
			<Dialog
				id={VERSIONS_DIALOG}
				title={t("fullscreen.versions.title")}
				width="md"
			>
				<div ref={list} className="flex flex-col gap-5">
					{sources
						.filter(({ versions }) => versions.length)
						.map(({ app, key, name, versions }) => (
							<section
								key={key}
								aria-label={several ? name : undefined}
								className="flex flex-col gap-2"
							>
								{several && (
									<h3 className="type-label text-sm text-fg-subtle">{name}</h3>
								)}
								{versions.map((instance) => {
									const { version } = instance;
									const current = app.id === appId && version === instanceId;
									return (
										<Link
											key={version}
											to={fullscreenHref(app.id, version)}
											aria-current={current ? "true" : undefined}
											onClick={() => closeDialog(VERSIONS_DIALOG)}
											className={`flex flex-row items-center gap-3 rounded-field border px-4 py-3 transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${tileEdge(current)} ${current ? "bg-raised" : "hover:bg-raised"}`}
										>
											<span
												data-checked={current || undefined}
												className="choice-mark size-5 shrink-0"
											/>
											<span className="flex min-w-0 flex-col">
												<span className="truncate text-base font-medium text-fg">
													{instance.name && instance.name !== app.name
														? instance.name
														: t("version.label", {
																version: shownVersion(instance),
															})}
												</span>
												<span className="truncate text-sm text-fg-subtle tabular-nums">
													{hintOf(app, instance)}
												</span>
											</span>
										</Link>
									);
								})}
							</section>
						))}
				</div>
			</Dialog>
		</>
	);
};

export default FullscreenVersions;
