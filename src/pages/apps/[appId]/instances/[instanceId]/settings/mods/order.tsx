import { RiArrowDownLine, RiArrowUpLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog from "#components/ui/dialog.js";
import { settingsCard } from "#components/ui/settings.js";
import { overlapOf, type SharedFile } from "#lib/mods/order.js";

const ORDER_DIALOG = "mod-order-dialog";

const buttonId = (id: string, by: -1 | 1) =>
	`mod-order-${by < 0 ? "up" : "down"}-${id}`;

interface ModOrderProps {
	// The mods that are on, in the order they go in the folder
	mods: { id: string; name: string }[];
	files: SharedFile[];
	// The order with `id` one place up or down; undefined when it can't go there
	moved: (id: string, by: -1 | 1) => string[] | undefined;
	onOrder: (order: string[]) => void;
	// Back to the registry's order; not set when it is that already
	onReset?: () => void;
	disabled: boolean;
}

/** The order the mods' files go in the folder in: the last one wins. */
const ModOrderDialog = ({
	mods,
	files,
	moved,
	onOrder,
	onReset,
	disabled,
}: ModOrderProps) => {
	const t = useTranslations();
	const [told, setTold] = useState("");
	const order = mods.map((mod) => mod.id);
	const nameOf = (id: string) => mods.find((mod) => mod.id === id)?.name ?? id;

	const move = (id: string, by: -1 | 1) => {
		const next = moved(id, by);
		if (!next) return;
		onOrder(next);
		setTold(
			t("settings.mods.order.moved", {
				name: nameOf(id),
				place: next.filter((other) => order.includes(other)).indexOf(id) + 1,
				total: order.length,
			}),
		);
		// The row moved in the page, which can take the focus from its button;
		// at an end that button is off, so the other one gets it
		requestAnimationFrame(() => {
			const same = document.getElementById(
				buttonId(id, by),
			) as HTMLButtonElement | null;
			if (same && !same.disabled) same.focus();
			else document.getElementById(buttonId(id, by < 0 ? 1 : -1))?.focus();
		});
	};

	return (
		<Dialog
			id={ORDER_DIALOG}
			width="lg"
			title={t("settings.mods.order.title")}
			description={t("settings.mods.order.description")}
			onClose={() => setTold("")}
		>
			{mods.length ? (
				<ol className={settingsCard}>
					{mods.map((mod, index) => {
						const overlap = overlapOf(files, order, mod.id);
						return (
							<li
								key={mod.id}
								className="flex flex-row items-center gap-3 px-3 py-1.5"
							>
								<span className="w-5 shrink-0 text-end text-xs text-fg-faint tabular-nums">
									{index + 1}
								</span>
								<div className="flex min-w-0 flex-1 flex-col gap-0.5">
									<span className="truncate text-[13px] leading-5 text-fg">
										{mod.name}
									</span>
									{overlap && (
										<span className="text-xs leading-4.5 text-fg-subtle">
											{t("settings.mods.order.overlap", {
												names: overlap.others.map(nameOf).join(", "),
												files: overlap.files,
												won: overlap.won,
											})}
										</span>
									)}
								</div>
								<div className="flex shrink-0 flex-row gap-0.5">
									<Button
										id={buttonId(mod.id, -1)}
										variant="ghost"
										size="icon"
										className="size-8"
										aria-label={t("settings.mods.order.up", {
											name: mod.name,
										})}
										disabled={disabled || !moved(mod.id, -1)}
										onClick={() => move(mod.id, -1)}
									>
										<RiArrowUpLine />
									</Button>
									<Button
										id={buttonId(mod.id, 1)}
										variant="ghost"
										size="icon"
										className="size-8"
										aria-label={t("settings.mods.order.down", {
											name: mod.name,
										})}
										disabled={disabled || !moved(mod.id, 1)}
										onClick={() => move(mod.id, 1)}
									>
										<RiArrowDownLine />
									</Button>
								</div>
							</li>
						);
					})}
				</ol>
			) : (
				<span className="text-[13px] text-fg-subtle">
					{t("settings.mods.order.none")}
				</span>
			)}
			<span aria-live="polite" className="sr-only">
				{told}
			</span>
			<div className="flex flex-row items-center justify-between gap-4">
				<span className="text-xs leading-4.5 text-fg-faint">
					{t("settings.mods.order.apply_hint")}
				</span>
				<Button
					size="sm"
					variant="ghost"
					disabled={disabled || !onReset}
					onClick={onReset}
				>
					{t("settings.mods.order.reset")}
				</Button>
			</div>
		</Dialog>
	);
};

export { ORDER_DIALOG };
export default ModOrderDialog;
