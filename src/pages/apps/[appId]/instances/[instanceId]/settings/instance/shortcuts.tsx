import { RiAddLine, RiDeleteBinLine, RiLoopRightLine } from "@remixicon/react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	createShortcuts,
	removeShortcuts,
	type ShortcutPlace,
	shortcutPlaceLabel,
	shortcutPlaces,
	useShortcutPlaces,
} from "#lib/system/shortcuts.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

interface ShortcutsSectionProps {
	appData: AppDetails;
	instanceData: InstanceDetails;
	// More rows about where the game is listed
	children: ReactNode;
}

/**
 * The instance's desktop, Start menu and Steam shortcuts: made, made again with the
 * current name and picture, or removed (see lib/system/shortcuts).
 */
const ShortcutsSection = ({
	appData,
	instanceData,
	children,
}: ShortcutsSectionProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const places = useShortcutPlaces();
	const [present, setPresent] = useState<ShortcutPlace[]>([]);
	// The place being changed
	const [busy, setBusy] = useState<ShortcutPlace>();

	const refresh = useCallback(
		() =>
			shortcutPlaces(appData, instanceData)
				.then(setPresent)
				.catch((err) => console.warn("Finding the shortcuts failed:", err)),
		[appData, instanceData],
	);
	useEffect(() => {
		refresh();
	}, [refresh]);

	const change = async (place: ShortcutPlace, remove: boolean) => {
		setBusy(place);
		try {
			if (remove) await removeShortcuts(appData, instanceData, [place]);
			else await createShortcuts(appData, instanceData, [place]);
		} catch (err) {
			await showError(err, { params: { game: appData.name } });
		} finally {
			await refresh();
			setBusy(undefined);
		}
	};

	return (
		<SettingsSection
			title={t("settings.sections.shortcuts")}
			footer={places.length ? t("settings.instance.shortcuts.hint") : undefined}
		>
			{places.map((place) => {
				const made = present.includes(place);
				return (
					<SettingRow
						key={place}
						label={shortcutPlaceLabel(t, place)}
						hint={
							<>
								{made && (
									<span className="text-fg-muted">
										{t("settings.instance.shortcuts.made")} ·{" "}
									</span>
								)}
								{t(`settings.instance.shortcuts.${place}_hint`)}
							</>
						}
					>
						<Button
							variant="secondary"
							size="sm"
							disabled={!!busy}
							onClick={() => change(place, false)}
						>
							{made ? (
								<RiLoopRightLine className="size-4" />
							) : (
								<RiAddLine className="size-4" />
							)}
							{made
								? t("settings.instance.shortcuts.update")
								: t("settings.instance.shortcuts.create")}
						</Button>
						{made && (
							<Button
								variant="ghost"
								size="sm"
								disabled={!!busy}
								onClick={() => change(place, true)}
							>
								<RiDeleteBinLine className="size-4" />
								{t("settings.instance.shortcuts.remove")}
							</Button>
						)}
					</SettingRow>
				);
			})}
			{children}
		</SettingsSection>
	);
};

export default ShortcutsSection;
