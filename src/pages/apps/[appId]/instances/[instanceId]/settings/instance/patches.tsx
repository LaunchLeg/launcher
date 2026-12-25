import { RiFileSearchLine } from "@remixicon/react";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import TaskChanges from "#components/patches/taskChanges.js";
import { useDownload } from "#components/providers/download.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { SettingRow } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import { useErrors } from "#lib/core/hooks.js";
import { type PatchPreview, previewPatches } from "#lib/patches/preview.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, InstanceDetails, Os } from "#schema/registry.js";

const DIALOG_ID = "patch-preview-dialog";

interface PatchesRowProps {
	appData: AppDetails;
	instanceData: InstanceDetails;
	entry: LibraryEntry;
	variant: Os;
}

/** Shows what the version's patches would change now, without changing it. */
const PatchesRow = ({
	appData,
	instanceData,
	entry,
	variant,
}: PatchesRowProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { downloadState } = useDownload();
	// Files are on their way into the folder: what is there says little
	const busy = downloadState.some(
		(item) => item.installDir === entry.installPath && isPending(item),
	);
	const [patches, setPatches] = useState<PatchPreview[]>();
	// The look asked for last: one closed before it was done is dropped
	const asked = useRef(0);

	const preview = async () => {
		const run = ++asked.current;
		setPatches(undefined);
		openDialog(DIALOG_ID);
		try {
			const found = await previewPatches(appData, instanceData, entry, variant);
			if (asked.current === run) setPatches(found);
		} catch (err) {
			if (asked.current !== run) return;
			closeDialog(DIALOG_ID);
			await showError(err);
		}
	};

	return (
		<>
			<SettingRow
				label={t("settings.instance.patches.label")}
				hint={t("settings.instance.patches.hint")}
				htmlFor="instance-preview-patches"
			>
				<Button
					id="instance-preview-patches"
					size="sm"
					disabled={busy}
					onClick={preview}
				>
					<RiFileSearchLine />
					{t("settings.instance.patches.preview")}
				</Button>
			</SettingRow>
			<Dialog
				id={DIALOG_ID}
				title={t("settings.instance.patches.label")}
				description={t("settings.instance.patches.description")}
				onClose={() => {
					asked.current++;
				}}
			>
				{patches ? (
					patches.map((patch) => (
						<section
							key={`${patch.when}|${patch.id}`}
							className="flex flex-col gap-2"
						>
							<h3 className="flex flex-row flex-wrap items-baseline gap-x-2 text-sm text-fg">
								{patch.name}
								<span className="text-xs text-fg-subtle">
									{t(`settings.instance.patches.when.${patch.when}`)}
								</span>
							</h3>
							<ol className="flex flex-col divide-y divide-line-soft rounded-field border border-line">
								{patch.tasks.map((task, index) => (
									<li
										// biome-ignore lint/suspicious/noArrayIndexKey: a patch's tasks keep their order
										key={index}
										className="flex min-w-0 flex-col gap-1.5 px-3 py-2"
									>
										<TaskChanges preview={task} />
									</li>
								))}
							</ol>
						</section>
					))
				) : (
					<span
						role="status"
						className="flex flex-row items-center gap-2 text-[13px] text-fg-subtle"
					>
						<Spinner className="size-3.5 fill-spinner text-spinner-track" />
						{t("settings.instance.patches.loading")}
					</span>
				)}
				<div className="flex flex-row justify-end">
					<Button onClick={() => closeDialog(DIALOG_ID)}>
						{t("settings.instance.patches.close")}
					</Button>
				</div>
			</Dialog>
		</>
	);
};

export default PatchesRow;
