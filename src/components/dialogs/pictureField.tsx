import { RiImageLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { SettingField } from "#components/ui/settings.js";
import { PICTURE_TYPES } from "#schema/launcherData.js";

/** The path picked; null: none any more; undefined: as it was. */
type PickedPicture = string | null | undefined;

interface PictureFieldProps {
	label: string;
	hint: string;
	value: PickedPicture;
	// There is one already
	saved: boolean;
	onChange: (value: PickedPicture) => void;
}

/** Picks a picture for a game, or takes it away. */
const PictureField = ({
	label,
	hint,
	value,
	saved,
	onChange,
}: PictureFieldProps) => {
	const t = useTranslations();
	const pick = async () => {
		const path = await open({
			multiple: false,
			directory: false,
			filters: [
				{ name: t("library.own.images"), extensions: [...PICTURE_TYPES] },
			],
		});
		if (path) onChange(path);
	};
	return (
		<SettingField label={label} hint={hint}>
			<div className="flex min-w-0 flex-row items-center gap-1.5">
				<Button
					onClick={pick}
					aria-label={`${t("library.own.pick_cover")} (${label})`}
				>
					<RiImageLine />
					{t("library.own.pick_cover")}
				</Button>
				{(value === undefined ? saved : value) && (
					<>
						<span className="min-w-0 truncate px-1.5 text-[13px] text-fg-muted">
							{value
								? value.slice(
										Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) +
											1,
									)
								: t("library.own.has_cover")}
						</span>
						<Button variant="ghost" onClick={() => onChange(null)}>
							{t("library.own.no_cover")}
						</Button>
					</>
				)}
			</div>
		</SettingField>
	);
};

export type { PickedPicture };
export default PictureField;
