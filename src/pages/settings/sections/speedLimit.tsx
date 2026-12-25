import { useTranslations } from "use-intl";
import { TextInput } from "#components/ui/field.js";
import { SettingRow } from "#components/ui/settings.js";
import { isSpeedLimit } from "#lib/settings/preferences.js";

/** A speed limit in MB/s, typed as text; empty is no limit. */
const SpeedLimitRow = ({
	id,
	label,
	hint,
	value,
	onChange,
}: {
	id: string;
	label: string;
	hint: string;
	value: string;
	onChange: (value: string) => void;
}) => {
	const t = useTranslations();
	return (
		<SettingRow label={label} hint={hint} htmlFor={id}>
			{/* TextInput fills what it is in; wide enough for "No limit" in
			    every language */}
			<div className="w-48 shrink-0">
				<TextInput
					id={id}
					type="number"
					inputMode="decimal"
					mono
					min={0.1}
					max={1000}
					step={0.1}
					placeholder={t("settings.launcher.speed_limit.none")}
					value={value}
					aria-invalid={!!value.trim() && !isSpeedLimit(Number(value))}
					onChange={(e) => onChange(e.target.value)}
					trailing={
						<span className="pr-2 text-xs text-fg-faint">
							{t("settings.launcher.speed_limit.unit")}
						</span>
					}
				/>
			</div>
		</SettingRow>
	);
};

export default SpeedLimitRow;
