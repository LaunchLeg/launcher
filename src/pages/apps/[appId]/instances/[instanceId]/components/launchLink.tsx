import { RiPlayFill } from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";

const LAUNCH_LINK_DIALOG = "launch-link-dialog";

interface LaunchLinkDialogProps {
	game: string;
	// The startup parameters the link passes, exactly as they are passed
	linkArgs: string[];
	onClose: () => void;
	disabled: boolean;
	onLaunch: (args: string[]) => void;
}

/** Asks before a link launches the game with extra startup parameters. */
const LaunchLinkDialog = ({
	game,
	linkArgs,
	onClose,
	disabled,
	onLaunch,
}: LaunchLinkDialogProps) => {
	const t = useTranslations();
	return (
		<Dialog
			id={LAUNCH_LINK_DIALOG}
			title={t("deeplink.launch.header", { game })}
			description={t("deeplink.launch.description")}
			onClose={onClose}
		>
			<ul className="flex flex-row flex-wrap gap-1.5 rounded-field border border-line-field bg-well p-2">
				{linkArgs.map((arg, index) => (
					<li
						// Parameters can repeat; their order is what counts
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						key={index}
						className="rounded-chip bg-tint-strong px-1.5 py-0.5 font-mono text-xs break-all text-fg"
					>
						{arg}
					</li>
				))}
			</ul>
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={() => closeDialog(LAUNCH_LINK_DIALOG)}>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					disabled={disabled}
					onClick={() => {
						const args = linkArgs;
						closeDialog(LAUNCH_LINK_DIALOG);
						onLaunch(args);
					}}
				>
					<RiPlayFill />
					{t("version.launch")}
				</Button>
			</div>
		</Dialog>
	);
};

export { LAUNCH_LINK_DIALOG };
export default LaunchLinkDialog;
