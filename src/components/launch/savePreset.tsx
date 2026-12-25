import { RiSaveLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import EnvEditor from "#components/launch/env.js";
import Button from "#components/ui/button.js";
import ChipInput from "#components/ui/chips.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import { useErrors } from "#lib/core/hooks.js";
import { joinArgs, tokenizeArgs } from "#lib/launch/options.js";
import {
	USER_PRESET_PREFIX,
	type UserPreset,
	userPresetSchema,
} from "#schema/library.js";

const SAVE_PRESET_DIALOG = "save-preset-dialog";

interface SavePresetDialogProps {
	// What it starts with: a preset to edit, or the current arguments and
	// variables for a new one
	initial: Partial<UserPreset>;
	// Saves the preset (a new id for a new one); the list is the caller's
	onSave: (preset: UserPreset) => Promise<void>;
}

/** Names a preset of the user's and what it adds, to pick on any instance. */
const SavePresetDialog = ({ initial, onSave }: SavePresetDialogProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [args, setArgs] = useState("");
	const [env, setEnv] = useState("");
	const [saving, setSaving] = useState(false);
	// Opened again for another preset: its fields
	useEffect(() => {
		setName(initial.name ?? "");
		setDescription(initial.description ?? "");
		setArgs(initial.args ?? "");
		setEnv(initial.env ?? "");
	}, [initial]);

	const editing = !!initial.id;
	const ready = !!name.trim() && (!!args.trim() || !!env.trim());

	const save = async () => {
		setSaving(true);
		try {
			await onSave(
				userPresetSchema.parse({
					id: initial.id ?? `${USER_PRESET_PREFIX}${crypto.randomUUID()}`,
					name: name.trim(),
					description: description.trim() || undefined,
					args: args.trim() || undefined,
					env: env.trim() || undefined,
				}),
			);
			closeDialog(SAVE_PRESET_DIALOG);
		} catch (err) {
			await showError(err);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog
			id={SAVE_PRESET_DIALOG}
			width="lg"
			title={
				editing
					? t("launch.presets.edit_title")
					: t("launch.presets.save_title")
			}
			description={t("launch.presets.save_description")}
		>
			<div className="flex flex-col gap-3">
				<div className="flex flex-col gap-1.5">
					<label htmlFor="preset-name" className="text-[13px] text-fg">
						{t("launch.presets.name")}
					</label>
					<TextInput
						id="preset-name"
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="preset-description" className="text-[13px] text-fg">
						{t("launch.presets.description")}
					</label>
					<TextInput
						id="preset-description"
						value={description}
						onChange={(e) => setDescription(e.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="preset-args" className="text-[13px] text-fg">
						{t("launch.args.label")}
					</label>
					<ChipInput
						id="preset-args"
						value={tokenizeArgs(args)}
						onChange={(tokens) => setArgs(joinArgs(tokens))}
						placeholder={t("launch.args.placeholder")}
						removeLabel={(token) => t("launch.args.remove", { arg: token })}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<label htmlFor="preset-env" className="text-[13px] text-fg">
						{t("launch.env.label")}
					</label>
					<EnvEditor id="preset-env" value={env} onChange={setEnv} />
				</div>
			</div>
			<div className="flex flex-row justify-end border-t border-line pt-3">
				<Button variant="primary" disabled={!ready || saving} onClick={save}>
					<RiSaveLine />
					{t("launch.presets.save")}
				</Button>
			</div>
		</Dialog>
	);
};

export { SAVE_PRESET_DIALOG };
export default SavePresetDialog;
