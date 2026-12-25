import { useLibrary } from "#components/providers/library.js";
import {
	instanceChoices,
	isSupportedInstance,
	pickChoices,
} from "#lib/instance/choices.js";
import { entryVariant, hostVariants } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { Picks } from "#lib/tasks/resolve.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { Os } from "#schema/registry.js";

interface VariantOptions extends LaunchTarget {
	pickState: PickState;
	installed: boolean;
	// It opens in a tool, and none runs here
	noTool: boolean;
}

/** The system an instance is installed for, and its choices' options. */
const useVariant = ({
	appId,
	instanceId,
	appData,
	instanceData,
	pickState: { chosenVariant, chosenOptions },
	installed,
	noTool,
}: VariantOptions) => {
	const library = useLibrary();

	// Variants this machine can use, preferred first. An installed instance
	// keeps the one pinned in its library entry; until then the download
	// dialog decides. `undefined`: nothing here runs on this machine.
	const variants = noTool ? [] : hostVariants(appData, instanceData);
	// It uses a task this launcher doesn't know: installing asks for an update
	const supported = isSupportedInstance(appData, instanceData);
	const usable = (os: Os | undefined) =>
		os && variants.includes(os) ? os : undefined;
	const pinned = entryVariant(library.getEntry(appId, instanceId));
	const variant =
		(installed ? pinned : usable(chosenVariant)) ??
		usable(pinned) ??
		variants[0];
	// The options of the instance's choices, likewise: the ones recorded,
	// until then the download dialog's picks over them (see
	// lib/instance/choices)
	const recordedOptions = library.getEntry(appId, instanceId)?.choices;
	const choicesFor = (os: Os, wanted: Picks = {}) =>
		pickChoices(
			instanceData,
			os,
			installed
				? recordedOptions
				: { ...recordedOptions, ...chosenOptions, ...wanted },
		);
	const choices = variant ? instanceChoices(instanceData, variant) : [];
	const choicePicks = variant ? choicesFor(variant) : {};

	return { supported, variants, variant, choices, choicePicks, choicesFor };
};

type Variants = ReturnType<typeof useVariant>;

export type { Variants };
export default useVariant;
