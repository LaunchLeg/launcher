import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import Select from "#components/ui/select.js";
import { SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	changeInterfaceSize,
	currentInterfaceSize,
	INTERFACE_SIZES,
	subscribeInterfaceSize,
} from "#lib/settings/interfaceSize.js";
import {
	getControllerNavigation,
	setControllerNavigation,
} from "#lib/settings/preferences.js";

/**
 * The interface size and controller navigation. Both act right away, outside
 * the settings draft: the size also changes with the keyboard.
 */
const InterfaceRows = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const size = useSyncExternalStore(
		subscribeInterfaceSize,
		currentInterfaceSize,
	);
	const [controller, setController] = useState(true);

	useEffect(() => {
		getControllerNavigation()
			.then(setController)
			.catch(() => {});
	}, []);

	const changeController = async (on: boolean) => {
		setController(on);
		try {
			await setControllerNavigation(on);
		} catch (err) {
			setController(!on);
			await showError(err);
		}
	};

	return (
		<>
			<SettingRow
				label={t("settings.launcher.interface_size.label")}
				hint={t("settings.launcher.interface_size.hint")}
				htmlFor="launcher-interface-size"
			>
				<Select
					id="launcher-interface-size"
					className="w-48"
					value={String(size)}
					options={INTERFACE_SIZES.map((percent) => ({
						value: String(percent),
						label: `${percent}%`,
					}))}
					onChange={(percent) => {
						changeInterfaceSize(Number(percent)).catch(showError);
					}}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.controller.label")}
				hint={t("settings.launcher.controller.hint")}
				htmlFor="launcher-controller"
			>
				<Switch
					id="launcher-controller"
					checked={controller}
					onCheckedChange={changeController}
				/>
			</SettingRow>
		</>
	);
};

export default InterfaceRows;
