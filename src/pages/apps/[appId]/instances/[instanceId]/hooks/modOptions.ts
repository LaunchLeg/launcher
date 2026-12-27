import { useTranslations } from "use-intl";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { pickedRules } from "#lib/mods/addons.js";
import {
	availableMods,
	inRequiredGroup,
	pickModVersion,
} from "#lib/mods/core.js";
import {
	isSupportedMod,
	modChoices,
	modVersion,
	offeredVersions,
	pickModChoices,
} from "#lib/mods/parts.js";
import type { ModOption } from "#pages/apps/[appId]/instances/[instanceId]/components/download/sources.js";
import type { DownloadEstimate } from "#pages/apps/[appId]/instances/[instanceId]/hooks/estimate.js";
import type { ModPicks } from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { ModDetails, Os } from "#schema/registry.js";

interface ModOptionsOptions
	extends Pick<LaunchTarget, "appData" | "instanceData"> {
	variant: Os | undefined;
	pickState: PickState;
	mods: ModPicks;
	estimate: Pick<DownloadEstimate, "loadSizes" | "loadManifests">;
}

/** The versions and sources to pick of the mods installed along. */
const useModOptions = ({
	appData,
	instanceData,
	variant,
	pickState: { addonPicks, modOptions, setModOptions },
	mods: {
		addonIsOn,
		applyAddonPicks,
		rulesFor,
		dialogModPicks,
		steamDownloadsFor,
		otherDownloadsFor,
	},
	estimate: { loadSizes, loadManifests },
}: ModOptionsOptions) => {
	const t = useTranslations();

	// Another version picked in the install dialog for a mod installed along
	// with it: the mods that need the one before go off with it; a mod that
	// rules it out keeps it from being picked
	const dialogVersionToggle = (mod: ModDetails, versionId: string) =>
		variant
			? pickModVersion(
					pickedRules(rulesFor(variant), addonPicks),
					mod,
					versionId,
					addonIsOn,
				)
			: undefined;
	const pickDialogVersion = (modId: string, versionId: string) => {
		if (!variant) return;
		const mod = availableMods(appData, instanceData, variant).find(
			(m) => m.id === modId,
		);
		const picked = mod && dialogVersionToggle(mod, versionId);
		if (!picked || picked.blockers.length) return;
		applyAddonPicks({
			changes: { ...addonPicks.changes, ...picked.changes },
			versions: { ...addonPicks.versions, ...picked.versions },
		});
	};
	// The mods installed along with it (the defaults, the picked ones of the
	// required groups and the updates and DLC checked) that come in several
	// versions or whose files come from a choice of places, with what they
	// use
	const modOptionRows: ModOption[] = variant
		? availableMods(appData, instanceData, variant)
				.filter(
					(mod) =>
						isSupportedMod(mod) &&
						addonIsOn(mod) &&
						(mod.when !== "launch" || inRequiredGroup(appData, mod)),
				)
				.flatMap((mod) => {
					const picked = dialogModPicks();
					const version = modVersion(
						mod,
						{
							modVersions: {
								...(picked.modVersions ?? {}),
								...addonPicks.versions,
							},
						},
						variant,
					);
					const versions = offeredVersions(mod, variant);
					const offered = modChoices(mod, version, variant).filter(
						(choice) => choice.options.length > 1,
					);
					return offered.length || versions.length > 1
						? [
								{
									mod,
									versions: versions.length > 1 ? versions : [],
									version: version?.id,
									versionBlocked: (id: string) => {
										const blockers =
											dialogVersionToggle(mod, id)?.blockers ?? [];
										return blockers.length
											? t("settings.mods.version.blocked", {
													names: blockers.map((m) => m.name).join(", "),
												})
											: undefined;
									},
									choices: offered,
									picks: pickModChoices(
										mod,
										version,
										variant,
										picked.modChoices?.[mod.id],
									),
								},
							]
						: [];
				})
		: [];
	// Another place picked for a mod's files, with the sizes of what it
	// downloads from there
	const pickModSource = (modId: string, choiceId: string, optionId: string) => {
		const next = {
			...modOptions,
			[modId]: { ...modOptions[modId], [choiceId]: optionId },
		};
		setModOptions(next);
		if (!variant) return;
		loadSizes(otherDownloadsFor(variant, undefined, addonPicks, next));
		loadManifests(steamDownloadsFor(variant, undefined, addonPicks, next));
	};

	return { modOptionRows, pickDialogVersion, pickModSource };
};

export default useModOptions;
