import { RiSparkling2Line } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import FormattedText from "#components/ui/formattedText.js";
import { readMarkdown } from "#lib/mods/sites/text.js";
import {
	checkWhatsNew,
	listReleases,
	markWhatsNewSeen,
	releases,
	useUnseenChanges,
} from "#lib/system/whatsNew.js";

const WHATS_NEW_DIALOG = "whats-new-dialog";

const openWhatsNew = () => {
	openDialog(WHATS_NEW_DIALOG);
	markWhatsNewSeen().catch((err) =>
		console.warn("Keeping the seen version failed:", err),
	);
};

/** What changed in each version of the launcher. Mounted once, in the app. */
const WhatsNewDialog = () => {
	const t = useTranslations();
	const [listed, setListed] = useState(releases);
	useEffect(() => {
		listReleases()
			.then(setListed)
			.catch(() => {});
		checkWhatsNew().catch((err) =>
			console.warn("Checking for the launcher's changes failed:", err),
		);
	}, []);
	return (
		<Dialog id={WHATS_NEW_DIALOG} width="md" title={t("updater.whats_new")}>
			<div className="flex max-h-[60vh] flex-col gap-6 overflow-y-auto">
				{listed.map(({ version, text }) => (
					<section key={version} className="flex flex-col gap-2">
						<h3 className="type-heading text-base text-fg-strong">
							{t("version.label", { version })}
						</h3>
						<FormattedText blocks={readMarkdown(text)} />
					</section>
				))}
			</div>
		</Dialog>
	);
};

/** After an update, until its changes were looked at. Nothing otherwise. */
const WhatsNewButton = ({ compact = false }: { compact?: boolean }) => {
	const t = useTranslations();
	if (!useUnseenChanges()) return null;
	const label = t("updater.whats_new");
	return (
		<Button
			variant="secondary"
			size={compact ? "icon" : "md"}
			className={compact ? "mx-auto" : "mb-1 w-full"}
			title={compact ? label : undefined}
			aria-label={compact ? label : undefined}
			onClick={openWhatsNew}
		>
			<RiSparkling2Line />
			{!compact && label}
		</Button>
	);
};

export { openWhatsNew, WhatsNewButton, WhatsNewDialog };
