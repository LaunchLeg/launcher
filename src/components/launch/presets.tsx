import {
	RiAddLine,
	RiDeleteBinLine,
	RiPencilLine,
	RiSaveLine,
} from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import PresetPicker from "#components/launch/picker.js";
import SavePresetDialog, {
	SAVE_PRESET_DIALOG,
} from "#components/launch/savePreset.js";
import { useAppSettings } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import { openDialog } from "#components/ui/dialog.js";
import { settingsCard } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import type { UserPreset } from "#schema/library.js";
import type { AppDetails, Os } from "#schema/registry.js";

interface LaunchPresetsProps {
	appId: string;
	app: Pick<AppDetails, "presets" | "presetGroups">;
	os: Os | undefined;
	// An instance's picked ids; not given, the user's presets are only
	// managed (the app's settings)
	picked?: string[];
	onChange?: (ids: string[]) => void;
	// What a new preset starts with: the arguments and variables being edited
	current: { args?: string; env?: string };
	disabled?: boolean;
}

/**
 * The presets to pick, the registry's and the user's, with saving the
 * current arguments and variables as a preset of the user's, and editing or
 * deleting those. The user's presets belong to the app, so every instance of
 * it offers them.
 */
const LaunchPresets = ({
	appId,
	app,
	os,
	picked,
	onChange,
	current,
	disabled,
}: LaunchPresetsProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { settings, update } = useAppSettings(appId);
	const userPresets = settings.userPresets ?? [];
	// What the dialog opens with: set when it opens, so it stays put
	const [initial, setInitial] = useState<Partial<UserPreset>>({});

	const openWith = (preset: Partial<UserPreset>) => {
		setInitial(preset);
		openDialog(SAVE_PRESET_DIALOG);
	};
	const save = async (preset: UserPreset) => {
		const exists = userPresets.some((p) => p.id === preset.id);
		await update({
			userPresets: exists
				? userPresets.map((p) => (p.id === preset.id ? preset : p))
				: [...userPresets, preset],
		});
	};
	// An instance that picked it keeps the id; it is skipped while missing
	const remove = (preset: UserPreset) =>
		update({
			userPresets: userPresets.filter((p) => p.id !== preset.id),
		}).catch(showError);

	const hasCurrent = !!current.args?.trim() || !!current.env?.trim();

	return (
		<div className="flex flex-col gap-2">
			{picked && onChange ? (
				<PresetPicker
					app={app}
					os={os}
					userPresets={userPresets}
					picked={picked}
					onChange={onChange}
					onEditUser={openWith}
					onDeleteUser={remove}
					disabled={disabled}
				/>
			) : (
				userPresets.length > 0 && (
					<div className={settingsCard}>
						{userPresets.map((preset) => (
							<div
								key={preset.id}
								className="flex flex-row items-center gap-3 px-3 py-2"
							>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="truncate text-[13px] text-fg">
										{preset.name}
									</span>
									{(preset.args || preset.env) && (
										<span className="truncate font-mono text-[11px] text-fg-faint">
											{[preset.args, preset.env?.split(/\r?\n/).join(" ")]
												.filter(Boolean)
												.join(" · ")}
										</span>
									)}
								</div>
								<Button
									variant="ghost"
									size="icon"
									className="size-7"
									disabled={disabled}
									aria-label={t("launch.presets.edit", { name: preset.name })}
									onClick={() => openWith(preset)}
								>
									<RiPencilLine />
								</Button>
								<Button
									variant="ghost"
									size="icon"
									className="size-7"
									disabled={disabled}
									aria-label={t("launch.presets.delete", {
										name: preset.name,
									})}
									onClick={() => remove(preset)}
								>
									<RiDeleteBinLine />
								</Button>
							</div>
						))}
					</div>
				)
			)}
			<div className="flex flex-row gap-1">
				{hasCurrent && (
					<Button
						variant="ghost"
						size="sm"
						disabled={disabled}
						onClick={() => openWith({ args: current.args, env: current.env })}
					>
						<RiSaveLine />
						{t("launch.presets.save_current")}
					</Button>
				)}
				<Button
					variant="ghost"
					size="sm"
					disabled={disabled}
					onClick={() => openWith({})}
				>
					<RiAddLine />
					{t("launch.presets.new")}
				</Button>
			</div>
			<SavePresetDialog initial={initial} onSave={save} />
		</div>
	);
};

export default LaunchPresets;
