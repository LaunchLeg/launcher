import { save } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { logName } from "#components/dialogs/gameLog.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { recentErrors } from "#lib/core/recentErrors.js";
import { bytesToSize } from "#lib/core/utils.js";
import { readTransferred } from "#lib/settings/preferences.js";
import { type LogFile, listLogs } from "#lib/system/logs.js";
import {
	buildReport,
	REPORTED_LOGS,
	reportDetails,
} from "#lib/system/problemReport.js";

const REPORT_DIALOG = "problem-report-dialog";
const DETAILS_FILE = "report.json";

interface ProblemReportProps {
	// Shown while set: the files are looked at anew each time
	open: boolean;
	onClose: () => void;
	onSaved: () => void;
}

/** Lists what goes into the file for a report, then saves it. */
const ProblemReportDialog = ({
	open,
	onClose,
	onSaved,
}: ProblemReportProps) => {
	const t = useTranslations();
	const language = useLocale();
	const { showError } = useErrors();
	const { registries } = useRegistry();
	const { entries, appSettings } = useLibrary();
	const { downloadState } = useDownload();
	const [logs, setLogs] = useState<LogFile[]>();
	const [saving, setSaving] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the logs are listed once each time it opens
	useEffect(() => {
		setLogs(undefined);
		if (!open) return;
		let live = true;
		listLogs()
			.then((found) => live && setLogs(found.slice(0, REPORTED_LOGS)))
			.catch((err) => {
				if (!live) return;
				// The rest can go without them
				setLogs([]);
				showError(err);
			});
		return () => {
			live = false;
		};
	}, [open]);

	const handleSave = async () => {
		setSaving(true);
		try {
			const path = await save({
				filters: [{ name: "ZIP", extensions: ["zip"] }],
				defaultPath: `${BRAND.name}-report-${new Date().toISOString().slice(0, 10)}.zip`,
			});
			if (!path) return;
			const details = reportDetails({
				language,
				settings: await readTransferred(),
				registries,
				entries,
				appSettings,
				downloads: downloadState,
				errors: recentErrors(),
			});
			await writeFile(
				path,
				await buildReport(
					details,
					(logs ?? []).map(({ name }) => name),
				),
			);
			onSaved();
			closeDialog(REPORT_DIALOG);
		} catch (err) {
			await showError(err, { defaultKey: "errors.build_report.failed" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog
			id={REPORT_DIALOG}
			width="md"
			title={t("settings.launcher.report.title")}
			description={t("settings.launcher.report.description")}
			dismissible={!saving}
			onClose={onClose}
		>
			<div className="flex flex-col gap-1.5">
				<p className="text-[13px] text-fg-muted">
					{t("settings.launcher.report.files")}
				</p>
				<ul className="flex max-h-64 flex-col gap-2 overflow-y-auto rounded-field border border-line-field bg-well px-3 py-2 text-[13px] wrap-anywhere text-fg">
					<li className="flex flex-col">
						<span className="font-mono text-xs leading-5">{DETAILS_FILE}</span>
						<span className="text-xs leading-4.5 text-fg-subtle">
							{t("settings.launcher.report.details")}
						</span>
					</li>
					{logs?.map(({ name, size }) => (
						<li key={name} className="flex flex-col">
							<span className="font-mono text-xs leading-5">logs/{name}</span>
							<span className="text-xs leading-4.5 text-fg-subtle tabular-nums">
								{[
									logName(name, entries) !== name && logName(name, entries),
									bytesToSize(size),
								]
									.filter(Boolean)
									.join(" · ")}
							</span>
						</li>
					))}
				</ul>
			</div>
			<div className="flex flex-row justify-end gap-2">
				<Button
					variant="ghost"
					disabled={saving}
					onClick={() => closeDialog(REPORT_DIALOG)}
				>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					disabled={saving || !logs}
					onClick={handleSave}
				>
					{t("settings.launcher.report.save")}
				</Button>
			</div>
		</Dialog>
	);
};

export { ProblemReportDialog, REPORT_DIALOG };
