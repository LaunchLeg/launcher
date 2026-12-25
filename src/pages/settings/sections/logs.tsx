import {
	RiDeleteBinLine,
	RiFileTextLine,
	RiFileZipLine,
	RiFolderOpenLine,
} from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { openLog } from "#components/dialogs/gameLog.js";
import {
	ProblemReportDialog,
	REPORT_DIALOG,
} from "#components/dialogs/problemReport.js";
import Button from "#components/ui/button.js";
import { openDialog } from "#components/ui/dialog.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { deleteLogs, openLogsFolder } from "#lib/launch/game.js";

/**
 * The games' launch logs (<config>/logs, see lib/launch/game): read them, open
 * their folder or delete them, and save them with the rest of what a report of
 * a problem needs. All act right away, outside the settings draft.
 */
const LogsSection = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [deleting, setDeleting] = useState(false);
	// What was done last, shown under the card
	const [note, setNote] = useState<string>();
	const [reporting, setReporting] = useState(false);

	const handleOpen = async () => {
		try {
			await openLogsFolder();
		} catch (err) {
			await showError(err);
		}
	};

	const handleDelete = async () => {
		setDeleting(true);
		try {
			setNote(
				t("settings.launcher.logs.deleted", { count: await deleteLogs() }),
			);
		} catch (err) {
			await showError(err);
		} finally {
			setDeleting(false);
		}
	};

	return (
		<SettingsSection
			title={t("settings.sections.logs")}
			footer={note && <span role="status">{note}</span>}
		>
			<SettingRow
				label={t("settings.launcher.logs.label")}
				hint={t("settings.launcher.logs.hint")}
			>
				<div className="flex flex-wrap gap-2">
					<Button variant="secondary" size="sm" onClick={() => openLog()}>
						<RiFileTextLine className="size-4" />
						{t("logs.show")}
					</Button>
					<Button variant="secondary" size="sm" onClick={handleOpen}>
						<RiFolderOpenLine className="size-4" />
						{t("settings.launcher.logs.open")}
					</Button>
					<Button
						variant="secondary"
						size="sm"
						disabled={deleting}
						onClick={handleDelete}
					>
						<RiDeleteBinLine className="size-4" />
						{t("settings.launcher.logs.delete")}
					</Button>
				</div>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.report.label")}
				hint={t("settings.launcher.report.hint")}
			>
				<Button
					variant="secondary"
					size="sm"
					onClick={() => {
						setNote(undefined);
						setReporting(true);
						openDialog(REPORT_DIALOG);
					}}
				>
					<RiFileZipLine className="size-4" />
					{t("settings.launcher.report.button")}
				</Button>
			</SettingRow>
			<ProblemReportDialog
				open={reporting}
				onClose={() => setReporting(false)}
				onSaved={() => setNote(t("settings.launcher.report.saved"))}
			/>
		</SettingsSection>
	);
};

export default LogsSection;
