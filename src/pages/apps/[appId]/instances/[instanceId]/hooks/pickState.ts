import { useEffect, useState } from "react";
import { type AddonPicks, NO_PICKS } from "#lib/mods/addons.js";
import type { Picks } from "#lib/tasks/resolve.js";
import type { Os } from "#schema/registry.js";

/** What the user picked in the install dialog, until it is installed. */
const usePickState = (appId: string, instanceId: string) => {
	// The mod picked per required group, where the user changed it
	const [groupPicks, setGroupPicks] = useState<Record<string, string>>({});
	// The updates and DLC checked in the install dialog
	const [addonPicks, setAddonPicks] = useState<AddonPicks>(NO_PICKS);
	// The options picked in the install dialog for the mods installed along,
	// by mod id and choice id
	const [modOptions, setModOptions] = useState<Record<string, Picks>>({});
	// Whether the install dialog installs the missing tool along
	const [withTool, setWithTool] = useState(true);
	// The tool picked in the install dialog, when several can open the game
	const [pickedTool, setPickedTool] = useState<string | undefined>(undefined);
	// The variant picked in the download dialog, when there is a choice
	const [chosenVariant, setChosenVariant] = useState<Os | undefined>(undefined);
	// The options picked in the download dialog, by choice id
	const [chosenOptions, setChosenOptions] = useState<Picks>({});

	// biome-ignore lint/correctness/useExhaustiveDependencies: the picks are for the instance shown before
	useEffect(() => {
		setChosenVariant(undefined);
		setChosenOptions({});
		setGroupPicks({});
		setAddonPicks(NO_PICKS);
		setModOptions({});
		setWithTool(true);
		setPickedTool(undefined);
	}, [appId, instanceId]);

	return {
		groupPicks,
		setGroupPicks,
		addonPicks,
		setAddonPicks,
		modOptions,
		setModOptions,
		withTool,
		setWithTool,
		pickedTool,
		setPickedTool,
		chosenVariant,
		setChosenVariant,
		chosenOptions,
		setChosenOptions,
	};
};

type PickState = ReturnType<typeof usePickState>;

export type { PickState };
export default usePickState;
