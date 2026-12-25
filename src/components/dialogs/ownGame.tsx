import { RiImageLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { type FormEvent, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { navigate } from "wouter/use-browser-location";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { PathField, TextInput } from "#components/ui/field.js";
import { SettingField } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { deleteCover, saveCover } from "#lib/data/library.js";
import { hostOs } from "#lib/instance/variants.js";
import {
	checkNew,
	newOwnEntry,
	type PickedFile,
	pickedFile,
} from "#lib/library/own.js";
import type { LibraryEntry } from "#schema/library.js";

const DIALOG_ID = "own-game-dialog";
const NAME_LENGTH = 100;
const IMAGES = ["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp"];
const PROGRAMS = ["exe", "bat", "cmd"];

// The game being changed, or a new one: every button opens the one dialog
let asked: { entry?: LibraryEntry } | undefined;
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

/** Asks for a game on this computer to add, or to change the one given. */
const openOwnGame = (entry?: LibraryEntry) => {
	flushSync(() => publish({ entry }));
	openDialog(DIALOG_ID);
};

const OwnGameForm = ({ entry }: { entry?: LibraryEntry }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { entries, addEntry, updateEntry } = useLibrary();
	const [picked, setPicked] = useState<Omit<PickedFile, "name"> | undefined>(
		entry?.own && {
			installPath: entry.installPath,
			file: entry.own.file,
			os: entry.os ?? "windows",
		},
	);
	const [name, setName] = useState(entry?.appName ?? "");
	const [args, setArgs] = useState("");
	// The picture picked; null: none any more
	const [cover, setCover] = useState<string | null>();
	const [saving, setSaving] = useState(false);
	const shownCover = cover === undefined ? entry?.own?.cover : cover;

	const pickFile = async () => {
		const host = hostOs() ?? "windows";
		const path = await open({
			multiple: false,
			directory: false,
			defaultPath: picked?.installPath,
			// Programs have no ending of their own elsewhere
			...(host === "windows" && {
				filters: [{ name: t("library.own.programs"), extensions: PROGRAMS }],
			}),
		});
		if (!path) return;
		const { name: suggested, ...file } = pickedFile(path, host);
		setPicked(file);
		if (!name.trim()) setName(suggested);
	};
	const pickCover = async () => {
		const path = await open({
			multiple: false,
			directory: false,
			filters: [{ name: t("library.own.images"), extensions: IMAGES }],
		});
		if (path) setCover(path);
	};

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!picked || !name.trim()) return;
		setSaving(true);
		try {
			checkNew(entries, picked, entry?.appId);
			const game = { ...picked, name: name.trim(), launchArgs: args };
			const next = entry ?? newOwnEntry(game);
			const before = entry?.own?.cover;
			const own = {
				file: picked.file,
				cover: cover ? await saveCover(next.appId, cover) : before,
				...(cover === null && { cover: undefined }),
			};
			if (entry)
				await updateEntry(entry.appId, entry.instanceId, {
					appName: game.name,
					installPath: picked.installPath,
					os: picked.os,
					own,
				});
			else await addEntry({ ...next, own });
			if (before && own.cover !== before)
				await deleteCover(next.appId, before).catch((err) =>
					console.warn("Deleting the old cover failed:", err),
				);
			closeDialog(DIALOG_ID);
			if (!entry) navigate(`/apps/${next.appId}/instances/${next.instanceId}`);
		} catch (err) {
			await showError(err, { defaultKey: "errors.library.save_failed" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<form className="flex flex-col gap-4" onSubmit={save}>
			<SettingField
				label={t("library.own.file")}
				hint={picked?.installPath}
				htmlFor="own-game-file"
			>
				<PathField
					id="own-game-file"
					value={picked?.file ?? ""}
					placeholder={t("library.own.pick_file")}
					onPick={pickFile}
				/>
			</SettingField>
			<SettingField label={t("library.own.name")} htmlFor="own-game-name">
				<TextInput
					id="own-game-name"
					value={name}
					maxLength={NAME_LENGTH}
					onChange={(event) => setName(event.target.value)}
				/>
			</SettingField>
			{!entry && (
				<SettingField label={t("library.own.args")} htmlFor="own-game-args">
					<TextInput
						id="own-game-args"
						mono
						spellCheck={false}
						placeholder="-windowed"
						value={args}
						onChange={(event) => setArgs(event.target.value)}
					/>
				</SettingField>
			)}
			<SettingField
				label={t("library.own.cover")}
				hint={t("library.own.cover_hint")}
			>
				<div className="flex min-w-0 flex-row items-center gap-1.5">
					<Button onClick={pickCover}>
						<RiImageLine />
						{t("library.own.pick_cover")}
					</Button>
					{shownCover && (
						<>
							<span className="min-w-0 truncate px-1.5 text-[13px] text-fg-muted">
								{cover
									? cover.slice(
											Math.max(
												cover.lastIndexOf("/"),
												cover.lastIndexOf("\\"),
											) + 1,
										)
									: t("library.own.has_cover")}
							</span>
							<Button variant="ghost" onClick={() => setCover(null)}>
								{t("library.own.no_cover")}
							</Button>
						</>
					)}
				</div>
			</SettingField>
			<div className="flex flex-row justify-end gap-2">
				<Button onClick={() => closeDialog(DIALOG_ID)}>
					{t("common.cancel")}
				</Button>
				<Button
					type="submit"
					variant="primary"
					disabled={saving || !picked || !name.trim()}
				>
					{entry ? t("library.own.save") : t("library.own.add")}
				</Button>
			</div>
		</form>
	);
};

/** A game from this computer: its file, name and picture. Mounted once, in the app. */
const OwnGameDialog = () => {
	const t = useTranslations();
	const shown = useSyncExternalStore(subscribe, () => asked);
	return (
		<Dialog
			id={DIALOG_ID}
			width="md"
			title={shown?.entry ? t("library.own.edit") : t("library.own.title")}
			description={shown?.entry ? undefined : t("library.own.description")}
			onClose={() => publish(undefined)}
		>
			{shown && <OwnGameForm entry={shown.entry} />}
		</Dialog>
	);
};

export { openOwnGame };
export default OwnGameDialog;
