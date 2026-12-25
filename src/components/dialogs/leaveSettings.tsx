import { useEffect } from "react";
import { useTranslations } from "use-intl";
import { useLeaveSettings } from "#components/settings/draft.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";

const LEAVE_DIALOG = "leave-settings-dialog";

/** Asks before leaving the settings with changes that are not applied. */
const LeaveSettingsDialog = () => {
	const t = useTranslations();
	const { asking, leave, stay } = useLeaveSettings();

	useEffect(() => {
		if (asking) openDialog(LEAVE_DIALOG);
		else closeDialog(LEAVE_DIALOG);
	}, [asking]);

	return (
		<Dialog
			id={LEAVE_DIALOG}
			width="md"
			title={t("settings.leave.header")}
			description={t("settings.leave.description")}
			onClose={stay}
		>
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={stay}>
					{t("settings.leave.stay")}
				</Button>
				<Button variant="danger" size="sm" onClick={leave}>
					{t("settings.leave.discard")}
				</Button>
			</div>
		</Dialog>
	);
};

export default LeaveSettingsDialog;
