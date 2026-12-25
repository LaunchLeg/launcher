import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Choices from "#components/ui/choices.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";

const MOVE_GAME_DIALOG = "move-game-dialog";

interface MoveGameDialogProps {
	game: string;
	// The folder just picked, and where in it the files would go
	folder: string;
	target: string;
	onMove: () => void;
	// The files are in the new folder already, or will be downloaded there
	onPoint: () => void;
}

/**
 * What picking another folder for an installed game means: its files go
 * along, or the launcher only looks for them there. Open it with
 * openDialog(MOVE_GAME_DIALOG).
 */
const MoveGameDialog = ({
	game,
	folder,
	target,
	onMove,
	onPoint,
}: MoveGameDialogProps) => {
	const t = useTranslations();
	const [choice, setChoice] = useState<"move" | "point">("move");
	return (
		<Dialog
			id={MOVE_GAME_DIALOG}
			width="lg"
			title={t("move.game.header", { game })}
			onClose={() => setChoice("move")}
		>
			<Choices
				legend={t("move.game.legend")}
				value={choice}
				onChange={setChoice}
				options={[
					{
						value: "move",
						label: t("move.game.move.label"),
						hint: t("move.game.move.hint"),
					},
					{
						value: "point",
						label: t("move.game.point.label"),
						hint: t("move.game.point.hint"),
					},
				]}
			/>
			<div className="flex min-w-0 flex-col gap-0.5">
				<span className="text-xs text-fg-subtle">
					{t("move.game.new_folder")}
				</span>
				<span className="font-mono text-xs break-all text-fg">
					{choice === "move" ? target : folder}
				</span>
			</div>
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={() => closeDialog(MOVE_GAME_DIALOG)}>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					onClick={() => {
						closeDialog(MOVE_GAME_DIALOG);
						if (choice === "move") onMove();
						else onPoint();
					}}
				>
					{choice === "move"
						? t("move.game.move.button")
						: t("move.game.point.button")}
				</Button>
			</div>
		</Dialog>
	);
};

export { MOVE_GAME_DIALOG };
export default MoveGameDialog;
