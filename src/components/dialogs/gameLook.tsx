import { type FormEvent, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import PictureField, {
	type PickedPicture,
} from "#components/dialogs/pictureField.js";
import { useAppSettings } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextArea, TextInput } from "#components/ui/field.js";
import { SettingField } from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { deleteCover, saveCover } from "#lib/data/library.js";
import { listedName } from "#lib/library/look.js";
import { isOwnGame } from "#lib/library/own.js";
import { NAME_LENGTH, NOTE_LENGTH } from "#schema/launcherData.js";
import type { AppDetails } from "#schema/registry.js";

const DIALOG_ID = "game-look-dialog";

// Every button opens the one dialog
let asked: AppDetails | undefined;
const listeners = new Set<() => void>();
const publish = (next: typeof asked) => {
	asked = next;
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Asks how to show a game: its name, pictures and a note. */
const openGameLook = (app: AppDetails) => {
	flushSync(() => publish(app));
	openDialog(DIALOG_ID);
};

const GameLookForm = ({ app }: { app: AppDetails }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { settings, update } = useAppSettings(app.id);
	// A game the player added has its name and cover in its own dialog
	const own = isOwnGame(app.id);
	const [name, setName] = useState(settings.customName ?? "");
	const [note, setNote] = useState(settings.note ?? "");
	const [cover, setCover] = useState<PickedPicture>();
	const [background, setBackground] = useState<PickedPicture>();
	const [saving, setSaving] = useState(false);

	const save = async (event: FormEvent) => {
		event.preventDefault();
		setSaving(true);
		try {
			const saved = async (
				picked: PickedPicture,
				before: string | undefined,
				kind: "cover" | "background",
			) =>
				picked === undefined
					? before
					: picked === null
						? undefined
						: saveCover(app.id, picked, kind);
			const { customCover, customBackground } = settings;
			const next = {
				customName: name.trim() || undefined,
				note: note.trim() || undefined,
				customCover: await saved(cover, customCover, "cover"),
				customBackground: await saved(
					background,
					customBackground,
					"background",
				),
			};
			await update(next);
			for (const [before, after] of [
				[customCover, next.customCover],
				[customBackground, next.customBackground],
			])
				if (before && before !== after)
					await deleteCover(app.id, before).catch((err) =>
						console.warn("Deleting the old picture failed:", err),
					);
			closeDialog(DIALOG_ID);
		} catch (err) {
			await showError(err, { defaultKey: "errors.library.save_failed" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<form className="flex flex-col gap-4" onSubmit={save}>
			{!own && (
				<SettingField label={t("look.name")} htmlFor="game-look-name">
					<TextInput
						id="game-look-name"
						value={name}
						maxLength={NAME_LENGTH}
						placeholder={listedName(app)}
						onChange={(event) => setName(event.target.value)}
					/>
				</SettingField>
			)}
			{!own && BRAND.customArtwork && (
				<PictureField
					label={t("look.cover")}
					hint={t("look.cover_hint")}
					value={cover}
					saved={!!settings.customCover}
					onChange={setCover}
				/>
			)}
			{BRAND.customArtwork && (
				<PictureField
					label={t("look.background")}
					hint={t("look.background_hint")}
					value={background}
					saved={!!settings.customBackground}
					onChange={setBackground}
				/>
			)}
			<SettingField
				label={t("look.note")}
				hint={t("look.note_hint")}
				htmlFor="game-look-note"
			>
				<TextArea
					id="game-look-note"
					value={note}
					maxLength={NOTE_LENGTH}
					onChange={(event) => setNote(event.target.value)}
				/>
			</SettingField>
			<div className="flex flex-row justify-end gap-2">
				<Button onClick={() => closeDialog(DIALOG_ID)}>
					{t("common.cancel")}
				</Button>
				<Button type="submit" variant="primary" disabled={saving}>
					{t("library.own.save")}
				</Button>
			</div>
		</form>
	);
};

/** How the player shows a game. Mounted once, in the app. */
const GameLookDialog = () => {
	const t = useTranslations();
	const app = useSyncExternalStore(subscribe, () => asked);
	return (
		<Dialog
			id={DIALOG_ID}
			width="md"
			title={t("look.title")}
			description={app && t("look.description", { game: listedName(app) })}
			onClose={() => publish(undefined)}
		>
			{app && <GameLookForm app={app} />}
		</Dialog>
	);
};

export { openGameLook };
export default GameLookDialog;
