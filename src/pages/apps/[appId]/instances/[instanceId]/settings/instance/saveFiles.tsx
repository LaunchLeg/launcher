import { RiArrowDownSLine, RiArrowRightSLine } from "@remixicon/react";
import { useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import RadioRow from "#components/ui/radio.js";
import { SettingField, SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	type FolderEntry,
	type FoundSaves,
	listSaveFolder,
	type SavesRequest,
} from "#lib/instance/saves.js";
import {
	choiceOf,
	isPicked,
	lostPicks,
	patternsOf,
	picksIn,
	togglePick,
} from "#lib/instance/savesChoice.js";

// More rows than this help nobody: a pattern does
const MAX_ROWS = 200;

interface FolderProps {
	request: SavesRequest;
	// The folder shown, "" for the one the player picked, else "/profiles"
	path: string;
	files: string[];
	// Read again when this changes: the files may have
	found: FoundSaves | undefined;
	disabled: boolean;
	onChange: (files: string[]) => void;
}

/** What is in one folder, to check the files and folders to back up. */
const Folder = ({ path, ...props }: FolderProps) => {
	const { request, files, found, disabled, onChange } = props;
	const t = useTranslations();
	const id = useId();
	const [entries, setEntries] = useState<FolderEntry[]>();
	// The folders opened or closed by hand; those with a pick in them are open
	const [open, setOpen] = useState<Record<string, boolean>>({});

	const requestKey = JSON.stringify({ ...request, files: [] });
	// biome-ignore lint/correctness/useExhaustiveDependencies: again when the saves were looked for again
	useEffect(() => {
		let live = true;
		listSaveFolder(JSON.parse(requestKey), path)
			.then((list) => live && setEntries(list))
			.catch((err) => {
				console.warn("Listing the save folder failed:", err);
				if (live) setEntries([]);
			});
		return () => {
			live = false;
		};
	}, [requestKey, path, found]);

	if (!entries) return null;
	const covered = !!path && isPicked(files, path);
	const lost = lostPicks(
		files,
		path,
		entries.map((entry) => entry.name),
	);
	const shown = entries.filter(
		(entry, index) => index < MAX_ROWS || isPicked(files, path, entry.name),
	);
	const hidden = entries.length - shown.length;
	const quiet = "px-3 py-2 text-xs leading-4.5 text-fg-subtle";

	return (
		<>
			{shown.map((entry, index) => {
				const full = `${path}/${entry.name}`;
				const isOpen =
					entry.folder && (open[full] ?? picksIn(files, full).length > 0);
				return (
					<div key={entry.name}>
						<RadioRow
							id={`${id}-${index}`}
							type="checkbox"
							checked={covered || isPicked(files, full)}
							// Taken with the folder it's in
							disabled={disabled || covered}
							onSelect={() => onChange(togglePick(files, full))}
							label={
								<span className="wrap-anywhere">
									{entry.folder ? `${entry.name}/` : entry.name}
								</span>
							}
							trailing={
								entry.folder ? (
									<Button
										variant="ghost"
										size="icon"
										className="size-7"
										aria-expanded={isOpen}
										aria-label={t("saves.only.open", { folder: entry.name })}
										onClick={() => setOpen({ ...open, [full]: !isOpen })}
									>
										{isOpen ? <RiArrowDownSLine /> : <RiArrowRightSLine />}
									</Button>
								) : (
									<span className="text-xs text-fg-faint tabular-nums">
										{bytesToSize(entry.size ?? 0)}
									</span>
								)
							}
						/>
						{isOpen && (
							<div className="pl-6">
								<Folder {...props} path={full} />
							</div>
						)}
					</div>
				);
			})}
			{lost.map((pick, index) => (
				<RadioRow
					key={pick}
					id={`${id}-lost-${index}`}
					type="checkbox"
					checked
					disabled={disabled}
					onSelect={() => onChange(togglePick(files, pick))}
					label={<span className="wrap-anywhere">{pick.slice(1)}</span>}
					hint={t("saves.only.lost")}
				/>
			))}
			{hidden > 0 && (
				<p className={quiet}>{t("saves.only.more", { count: hidden })}</p>
			)}
			{!entries.length && !lost.length && (
				<p className={quiet}>{t("saves.only.empty")}</p>
			)}
		</>
	);
};

interface SaveFilesProps {
	request: SavesRequest;
	// What the player chose; undefined for the whole folder
	files: string[] | undefined;
	found: FoundSaves | undefined;
	disabled: boolean;
	onChange: (files: string[] | undefined) => void;
}

/** Which files of the folder the player picked are saves: all, or some. */
const SaveFiles = ({
	request,
	files,
	found,
	disabled,
	onChange,
}: SaveFilesProps) => {
	const t = useTranslations();
	const saved = patternsOf(files ?? []).join(", ");
	// What is typed, until it is saved
	const [typed, setTyped] = useState<string>();
	const saveTyped = () => {
		if (typed === undefined) return;
		if (typed !== saved) onChange(choiceOf(files ?? [], typed));
		setTyped(undefined);
	};

	return (
		<>
			<SettingRow
				label={t("saves.only.label")}
				hint={t("saves.only.hint")}
				htmlFor="saves-only"
			>
				<Switch
					id="saves-only"
					checked={!!files}
					disabled={disabled}
					onCheckedChange={(on) => onChange(on ? [] : undefined)}
				/>
			</SettingRow>
			{files && (
				<>
					<fieldset
						aria-label={t("saves.only.files")}
						className="max-h-72 overflow-y-auto"
					>
						<Folder
							request={request}
							path=""
							files={files}
							found={found}
							disabled={disabled}
							onChange={onChange}
						/>
					</fieldset>
					<SettingField
						label={t("saves.only.patterns.label")}
						hint={t("saves.only.patterns.hint")}
						htmlFor="saves-only-patterns"
					>
						<TextInput
							id="saves-only-patterns"
							mono
							value={typed ?? saved}
							placeholder="*.sav, profile?.dat"
							disabled={disabled}
							onChange={(event) => setTyped(event.target.value)}
							onBlur={saveTyped}
							onKeyDown={(event) => {
								if (event.key === "Enter") saveTyped();
							}}
						/>
					</SettingField>
					<p
						role="status"
						className="px-3 py-2 text-xs leading-4.5 text-fg-subtle tabular-nums"
					>
						{files.length
							? t("saves.only.total", {
									count: found?.files ?? 0,
									size: bytesToSize(found?.bytes ?? 0),
								})
							: t("saves.only.none")}
					</p>
				</>
			)}
		</>
	);
};

export default SaveFiles;
