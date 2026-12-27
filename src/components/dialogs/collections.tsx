import { RiAddLine } from "@remixicon/react";
import { type FormEvent, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import useShelf from "#components/shell/shelf.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import Switch from "#components/ui/switch.js";
import { foldName } from "#lib/library/search.js";
import type { AppDetails } from "#schema/registry.js";

const GAME_DIALOG = "game-collections-dialog";
const NAME_DIALOG = "collection-name-dialog";
const DELETE_DIALOG = "collection-delete-dialog";
const NAME_LENGTH = 40;

// The games the dialog is about: any menu opens the one dialog
let chosen: readonly AppDetails[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Asks which collections a game is in, or several at once. */
const openGameCollections = (...apps: AppDetails[]) => {
	chosen = apps;
	for (const listener of listeners) listener();
	openDialog(GAME_DIALOG);
};

/** A name's field and what is wrong with it. */
const useCollectionName = (own?: { id: string; name: string }) => {
	const t = useTranslations();
	const { collections } = useShelf();
	// What was typed, over the name it has
	const [typed, setName] = useState<string>();
	const name = typed ?? own?.name ?? "";
	const taken = collections.some(
		(collection) =>
			collection.id !== own?.id &&
			foldName(collection.name) === foldName(name.trim()),
	);
	return {
		name: name.trim(),
		setName,
		valid: !!name.trim() && !taken,
		field: (
			<div className="flex min-w-0 grow flex-col gap-1">
				<TextInput
					value={name}
					maxLength={NAME_LENGTH}
					placeholder={t("collections.name")}
					aria-label={t("collections.name")}
					aria-invalid={taken}
					onChange={(event) => setName(event.target.value)}
				/>
				{taken && (
					<span role="alert" className="px-0.5 text-xs text-danger-fg">
						{t("collections.name_taken")}
					</span>
				)}
			</div>
		),
	};
};

/** The collections the games are in, and one more. Mounted once, in the app. */
const GameCollectionsDialog = () => {
	const t = useTranslations();
	const apps = useSyncExternalStore(subscribe, () => chosen);
	const { collections, isIn, setIn, create } = useShelf();
	const { name, setName, valid, field } = useCollectionName();
	const add = (event: FormEvent) => {
		event.preventDefault();
		if (!apps.length || !valid) return;
		create(name, ...apps.map((app) => app.id));
		setName(undefined);
	};

	return (
		<Dialog
			id={GAME_DIALOG}
			width="sm"
			title={t("collections.title")}
			description={
				apps.length > 1
					? t("library.count", { count: apps.length })
					: apps[0] && t("collections.of_game", { name: apps[0].name })
			}
			onClose={() => setName(undefined)}
		>
			{apps.length > 0 && collections.length > 0 && (
				<div className="flex max-h-72 flex-col overflow-y-auto">
					{collections.map((collection) => (
						// biome-ignore lint/a11y/noLabelWithoutControl: the switch in it
						<label
							key={collection.id}
							className="flex min-h-9 cursor-pointer flex-row items-center justify-between gap-3 rounded-inset px-2 text-sm text-fg hover:bg-tint-faint"
						>
							<span className="min-w-0 truncate">{collection.name}</span>
							<Switch
								aria-label={collection.name}
								checked={apps.every((app) => isIn(collection.id, app.id))}
								onCheckedChange={(on) => {
									for (const app of apps) setIn(collection.id, app.id, on);
								}}
							/>
						</label>
					))}
				</div>
			)}
			<form className="flex flex-row items-start gap-1.5" onSubmit={add}>
				{field}
				<Button type="submit" disabled={!valid}>
					<RiAddLine />
					{t("collections.create")}
				</Button>
			</form>
			<Button
				size="sm"
				className="place-self-end"
				onClick={() => closeDialog(GAME_DIALOG)}
			>
				{t("common.done")}
			</Button>
		</Dialog>
	);
};

/** Names a collection: a new one, or the one given. */
const CollectionNameDialog = ({
	collection,
	onCreated,
}: {
	collection?: { id: string; name: string };
	onCreated: (id: string) => void;
}) => {
	const t = useTranslations();
	const { create, rename } = useShelf();
	const { name, setName, valid, field } = useCollectionName(collection);
	const save = (event: FormEvent) => {
		event.preventDefault();
		if (!valid) return;
		if (collection) rename(collection.id, name);
		else onCreated(create(name));
		closeDialog(NAME_DIALOG);
	};

	return (
		<Dialog
			id={NAME_DIALOG}
			width="sm"
			title={collection ? t("collections.rename") : t("collections.new")}
			onClose={() => setName(undefined)}
		>
			<form className="flex flex-col gap-3" onSubmit={save}>
				{field}
				<div className="flex flex-row justify-end gap-1.5">
					<Button size="sm" onClick={() => closeDialog(NAME_DIALOG)}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" size="sm" variant="primary" disabled={!valid}>
						{collection ? t("collections.rename") : t("collections.create")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
};

const DeleteCollectionDialog = ({
	collection,
}: {
	collection?: { id: string; name: string };
}) => {
	const t = useTranslations();
	const { remove } = useShelf();
	return (
		<Dialog
			id={DELETE_DIALOG}
			width="sm"
			title={t("collections.delete_title", { name: collection?.name ?? "" })}
			description={t("collections.delete_hint")}
		>
			<div className="flex flex-row justify-end gap-1.5">
				<Button size="sm" onClick={() => closeDialog(DELETE_DIALOG)}>
					{t("common.cancel")}
				</Button>
				<Button
					size="sm"
					variant="danger"
					onClick={() => {
						if (collection) remove(collection.id);
						closeDialog(DELETE_DIALOG);
					}}
				>
					{t("collections.delete")}
				</Button>
			</div>
		</Dialog>
	);
};

const openCollectionName = () => openDialog(NAME_DIALOG);
const openCollectionDelete = () => openDialog(DELETE_DIALOG);

export {
	CollectionNameDialog,
	DeleteCollectionDialog,
	GameCollectionsDialog,
	openCollectionDelete,
	openCollectionName,
	openGameCollections,
};
