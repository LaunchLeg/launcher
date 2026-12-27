import { RiRefreshLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Choices from "#components/ui/choices.js";
import Dialog, { closeDialog } from "#components/ui/dialog.js";
import { shownVersion } from "#lib/library/renamed.js";
import {
	UPGRADE_DIALOG,
	type Upgrade,
} from "#pages/apps/[appId]/instances/[instanceId]/hooks/upgrade.js";

interface UpgradeDialogProps {
	game: string;
	upgrade: Upgrade;
}

/**
 * Asks before a listed version replaces the files of one that is no longer
 * listed, and which one when there are several.
 */
const UpgradeDialog = ({
	game,
	upgrade: { options, next, pick, folder, confirm, busy },
}: UpgradeDialogProps) => {
	const t = useTranslations();
	return (
		<Dialog
			id={UPGRADE_DIALOG}
			width="md"
			title={t("version.unlisted.dialog.header", { game })}
			description={t("version.unlisted.dialog.description")}
		>
			{options.length > 1 && (
				<Choices
					legend={t("version.unlisted.dialog.pick")}
					options={options.map((option) => {
						const version = shownVersion(option);
						const { name } = option;
						return {
							value: option.version,
							label: name ?? version,
							hint: name && name !== version ? version : undefined,
						};
					})}
					value={next?.version}
					onChange={pick}
				/>
			)}
			<div className="flex flex-col gap-1 rounded-inset border border-line bg-tint-faint px-3 py-2 text-[13px] leading-5 text-fg-muted">
				<p>{t("version.unlisted.dialog.files")}</p>
				<p className="font-mono text-[11px] break-all text-fg-faint">
					{folder}
				</p>
				<p>{t("version.unlisted.dialog.kept")}</p>
			</div>
			<div className="flex flex-row justify-end gap-2">
				<Button size="sm" onClick={() => closeDialog(UPGRADE_DIALOG)}>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					disabled={!next || busy}
					onClick={confirm}
				>
					<RiRefreshLine />
					{next
						? t("version.unlisted.update_to", { version: shownVersion(next) })
						: t("version.update")}
				</Button>
			</div>
		</Dialog>
	);
};

export default UpgradeDialog;
