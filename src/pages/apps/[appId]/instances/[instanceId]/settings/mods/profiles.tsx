import {
	RiCheckLine,
	RiDeleteBinLine,
	RiFileCopyLine,
	RiFolderOpenLine,
	RiSaveLine,
	RiUploadLine,
} from "@remixicon/react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readTextFile, writeTextFile } from "@tauri-apps/plugin-fs";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAppSettings } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextArea, TextInput } from "#components/ui/field.js";
import { SettingField, settingsCard } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	newProfile,
	profileCode,
	profileFile,
	readProfile,
} from "#lib/mods/profiles.js";
import type { ModProfile, ModProfileData } from "#schema/modProfile.js";

const PROFILES_DIALOG = "mod-profiles-dialog";

const NAME_LENGTH = 100;

// A name as a file's: without what a system doesn't allow in one
const fileName = (name: string) =>
	name.replace(/[<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "") || "mods";

interface ModProfilesProps {
	appId: string;
	// The instance's selection as it is stored
	current: () => ModProfileData;
	// Puts a profile in the draft
	onUse: (profile: ModProfile) => void;
	disabled: boolean;
	// The text of a profile dropped on the page, to import from here
	dropped: string | undefined;
	onDropTaken: () => void;
}

/** The game's mod profiles: saving, using and sharing them. */
const ModProfilesDialog = ({
	appId,
	current,
	onUse,
	disabled,
	dropped,
	onDropTaken,
}: ModProfilesProps) => {
	const t = useTranslations();
	const { settings, update } = useAppSettings(appId);
	const { showError } = useErrors();
	const profiles = settings.modProfiles ?? [];
	const [name, setName] = useState("");
	const [code, setCode] = useState("");
	const [copied, setCopied] = useState<string | undefined>();
	const [deleting, setDeleting] = useState<string | undefined>();
	const [added, setAdded] = useState<string | undefined>();
	const existing = profiles.find((profile) => profile.name === name.trim());

	// biome-ignore lint/correctness/useExhaustiveDependencies: once per file
	useEffect(() => {
		if (!dropped) return;
		setCode(dropped);
		openDialog(PROFILES_DIALOG);
		onDropTaken();
	}, [dropped]);

	const store = (next: ModProfile[]) => update({ modProfiles: next });
	const attempt = (work: () => Promise<unknown>) => () => {
		work().catch((err) => showError(err));
	};

	const saveCurrent = async () => {
		const profile = newProfile(name, current());
		await store(
			existing
				? profiles.map((p) =>
						p.id === existing.id ? { ...profile, id: existing.id } : p,
					)
				: [...profiles, profile],
		);
		setName("");
	};
	const add = async (text: string) => {
		const profile = await readProfile(appId, text);
		await store([...profiles, profile]);
		setCode("");
		setAdded(profile.name);
	};
	const filters = [{ name: "JSON", extensions: ["json"] }];
	const importFile = async () => {
		const path = await open({ filters });
		if (typeof path === "string") await add(await readTextFile(path));
	};
	const exportFile = async (profile: ModProfile) => {
		const path = await save({
			filters,
			defaultPath: `${fileName(profile.name)}.json`,
		});
		if (path) await writeTextFile(path, profileFile(appId, profile));
	};
	const copyCode = async (profile: ModProfile) => {
		await navigator.clipboard.writeText(await profileCode(appId, profile));
		setCopied(profile.id);
	};

	return (
		<Dialog
			id={PROFILES_DIALOG}
			width="lg"
			title={t("settings.mods.profiles.title")}
			description={t("settings.mods.profiles.description")}
			onClose={() => {
				setCopied(undefined);
				setDeleting(undefined);
				setAdded(undefined);
			}}
		>
			{profiles.length ? (
				<ul className={settingsCard}>
					{profiles.map((profile) => (
						<li
							key={profile.id}
							className="flex flex-row items-center gap-1 py-1.5 ps-3 pe-1.5"
						>
							<div className="flex min-w-0 flex-1 flex-col">
								<span className="truncate text-[13px] leading-5 text-fg">
									{profile.name}
								</span>
								<span className="text-xs leading-4.5 text-fg-subtle">
									{t("settings.mods.profiles.count", {
										count: [
											...Object.values(profile.data.mods),
											...(profile.data.custom ?? []),
										].filter((mod) => mod.on).length,
									})}
								</span>
							</div>
							{deleting === profile.id ? (
								<>
									<Button
										size="sm"
										variant="ghost"
										onClick={() => setDeleting(undefined)}
									>
										{t("common.cancel")}
									</Button>
									<Button
										size="sm"
										variant="danger"
										aria-label={t("settings.mods.profiles.delete", {
											name: profile.name,
										})}
										onClick={attempt(async () => {
											await store(profiles.filter((p) => p.id !== profile.id));
											setDeleting(undefined);
										})}
									>
										{t("settings.mods.profiles.delete_confirm")}
									</Button>
								</>
							) : (
								<>
									<Button
										variant="ghost"
										size="icon"
										className="size-8"
										title={t("settings.mods.profiles.copy_hint")}
										aria-label={t("settings.mods.profiles.copy", {
											name: profile.name,
										})}
										onClick={attempt(() => copyCode(profile))}
									>
										{copied === profile.id ? (
											<RiCheckLine />
										) : (
											<RiFileCopyLine />
										)}
									</Button>
									<Button
										variant="ghost"
										size="icon"
										className="size-8"
										title={t("settings.mods.profiles.export_hint")}
										aria-label={t("settings.mods.profiles.export", {
											name: profile.name,
										})}
										onClick={attempt(() => exportFile(profile))}
									>
										<RiUploadLine />
									</Button>
									<Button
										variant="ghost"
										size="icon"
										className="size-8"
										aria-label={t("settings.mods.profiles.delete", {
											name: profile.name,
										})}
										onClick={() => setDeleting(profile.id)}
									>
										<RiDeleteBinLine />
									</Button>
									<Button
										size="sm"
										disabled={disabled}
										aria-label={t("settings.mods.profiles.use_label", {
											name: profile.name,
										})}
										onClick={() => {
											onUse(profile);
											closeDialog(PROFILES_DIALOG);
										}}
									>
										{t("settings.mods.profiles.use")}
									</Button>
								</>
							)}
						</li>
					))}
				</ul>
			) : (
				<span className="text-[13px] text-fg-subtle">
					{t("settings.mods.profiles.none")}
				</span>
			)}
			<span aria-live="polite" className="sr-only">
				{copied
					? t("settings.mods.profiles.copied")
					: added
						? t("settings.mods.profiles.added", { name: added })
						: ""}
			</span>
			<div className={settingsCard}>
				<SettingField
					label={t("settings.mods.profiles.save_label")}
					hint={
						existing
							? t("settings.mods.profiles.save_over")
							: t("settings.mods.profiles.save_hint")
					}
					htmlFor="mod-profile-name"
				>
					<div className="flex flex-row gap-1.5">
						<TextInput
							id="mod-profile-name"
							placeholder={t("settings.mods.profiles.name")}
							maxLength={NAME_LENGTH}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
						<Button disabled={!name.trim()} onClick={attempt(saveCurrent)}>
							<RiSaveLine />
							{t("settings.mods.profiles.save")}
						</Button>
					</div>
				</SettingField>
				<SettingField
					label={t("settings.mods.profiles.import_label")}
					hint={t("settings.mods.profiles.import_hint")}
					htmlFor="mod-profile-code"
				>
					<TextArea
						id="mod-profile-code"
						mono
						spellCheck={false}
						placeholder={t("settings.mods.profiles.code")}
						value={code}
						onChange={(e) => setCode(e.target.value)}
					/>
					<div className="flex flex-row justify-end gap-1.5">
						<Button size="sm" variant="ghost" onClick={attempt(importFile)}>
							<RiFolderOpenLine />
							{t("settings.mods.profiles.import_file")}
						</Button>
						<Button
							size="sm"
							disabled={!code.trim()}
							onClick={attempt(() => add(code))}
						>
							{t("settings.mods.profiles.import")}
						</Button>
					</div>
				</SettingField>
			</div>
		</Dialog>
	);
};

export { PROFILES_DIALOG };
export default ModProfilesDialog;
