import {
	RiAddLine,
	RiDeleteBinLine,
	RiHardDrive3Line,
	RiMoreLine,
	RiPencilLine,
	RiRefreshLine,
	RiStarLine,
} from "@remixicon/react";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";
import {
	CollectionNameDialog,
	DeleteCollectionDialog,
	openCollectionDelete,
	openCollectionName,
} from "#components/dialogs/collections.js";
import useShelf from "#components/shell/shelf.js";
import Button from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import Select from "#components/ui/select.js";

/**
 * What the library is narrowed to besides a collection, whose ids are random:
 * the games that are installed, that have an update, or the favourites.
 */
const INSTALLED = "installed";
const UPDATES = "updates";
const FAVOURITES = "favourites";

// More collections than this are a list to pick from, not a row that keeps growing
const MOST_CHIPS = 3;

const FilterChip = ({
	pressed,
	count,
	onClick,
	children,
}: {
	pressed: boolean;
	// How many games it shows
	count?: number;
	onClick: () => void;
	children: ReactNode;
}) => (
	<button
		type="button"
		aria-pressed={pressed}
		onClick={onClick}
		className={`inline-flex h-8 max-w-56 shrink-0 cursor-pointer flex-row items-center gap-1.5 rounded-chip px-2.5 text-[13px] ring-1 transition-colors duration-150 ease-out-quint outline-none ring-inset focus-visible:ring-2 focus-visible:ring-focus/60 [&>svg]:size-4 [&>svg]:shrink-0 ${
			pressed
				? "bg-tint-strong text-fg-strong ring-line-bright"
				: "text-fg-subtle ring-line hover:bg-tint-faint hover:text-fg-soft"
		}`}
	>
		{children}
		{count !== undefined && (
			<span className="text-xs text-fg-faint tabular-nums">{count}</span>
		)}
	</button>
);

/**
 * The library's filters, one at a time, and what makes, renames and deletes
 * the player's collections.
 */
const CollectionFilters = ({
	value,
	installed,
	updates,
	onChange,
	children,
}: {
	value: string;
	// How many games are installed, and have an update
	installed: number;
	updates: number;
	onChange: (value: string) => void;
	// The library's other filters, at the end of the row
	children?: ReactNode;
}) => {
	const t = useTranslations();
	const { collections } = useShelf();
	const menu = useContextMenu();
	const open = collections.find((collection) => collection.id === value);
	// What the name dialog is about: the open collection, or a new one
	const [renaming, setRenaming] = useState(false);
	const pick = (next: string) => onChange(next === value ? "" : next);

	return (
		<div className="flex flex-row flex-wrap items-center gap-1.5 pr-10 pb-2.5 pl-6">
			<FilterChip pressed={!value} onClick={() => onChange("")}>
				{t("collections.all")}
			</FilterChip>
			<FilterChip
				pressed={value === INSTALLED}
				count={installed}
				onClick={() => pick(INSTALLED)}
			>
				<RiHardDrive3Line />
				{t("library.installed")}
			</FilterChip>
			{(updates > 0 || value === UPDATES) && (
				<FilterChip
					pressed={value === UPDATES}
					count={updates}
					onClick={() => pick(UPDATES)}
				>
					<RiRefreshLine />
					{t("library.updates")}
				</FilterChip>
			)}
			<FilterChip
				pressed={value === FAVOURITES}
				onClick={() => pick(FAVOURITES)}
			>
				<RiStarLine />
				{t("favourites.title")}
			</FilterChip>
			{collections.length > MOST_CHIPS ? (
				<Select
					value={open?.id ?? ""}
					options={[
						{ value: "", label: t("collections.title") },
						...collections.map(({ id, name }) => ({ value: id, label: name })),
					]}
					onChange={onChange}
					aria-label={t("collections.title")}
					className="max-w-48 min-w-0 grow basis-28"
				/>
			) : (
				collections.map((collection) => (
					<FilterChip
						key={collection.id}
						pressed={collection.id === value}
						onClick={() => pick(collection.id)}
					>
						<span className="truncate">{collection.name}</span>
					</FilterChip>
				))
			)}
			{open && (
				<Button
					variant="ghost"
					size="icon"
					title={t("collections.manage", { name: open.name })}
					aria-label={t("collections.manage", { name: open.name })}
					aria-haspopup="menu"
					onClick={menu([
						{
							label: t("collections.rename"),
							icon: RiPencilLine,
							onSelect: () => {
								setRenaming(true);
								openCollectionName();
							},
						},
						{
							label: t("collections.delete"),
							icon: RiDeleteBinLine,
							danger: true,
							onSelect: openCollectionDelete,
						},
					])}
				>
					<RiMoreLine />
				</Button>
			)}
			<Button
				variant="ghost"
				size={collections.length ? "icon" : "sm"}
				title={collections.length ? t("collections.new") : undefined}
				aria-label={t("collections.new")}
				onClick={() => {
					setRenaming(false);
					openCollectionName();
				}}
			>
				<RiAddLine />
				{/* Spelled out until the player knows what it makes */}
				{!collections.length && t("collections.new")}
			</Button>
			{children}
			<CollectionNameDialog
				collection={renaming ? open : undefined}
				onCreated={onChange}
			/>
			<DeleteCollectionDialog collection={open} />
		</div>
	);
};

export { FAVOURITES, INSTALLED, UPDATES };
export default CollectionFilters;
