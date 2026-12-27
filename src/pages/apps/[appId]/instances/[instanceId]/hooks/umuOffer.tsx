import { RiDownloadLine } from "@remixicon/react";
import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import Spinner from "#components/ui/spinner.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	type CompatStatus,
	compatStatus,
	installUmu,
	pythonSupportsUmu,
} from "#lib/launch/compat.js";
import { getUmuPrompted, setUmuPrompted } from "#lib/settings/preferences.js";

/**
 * The first Windows game on Linux without umu-launcher offers to install
 * it, once. `offerUmu` resolves false when the question is closed: nothing
 * launches. `umuDialog` is the question, to render with the page. With `onAsk`
 * it is called in place of the question, and nothing launches.
 */
const useUmuOffer = (onAsk?: () => void) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [umuOffer, setUmuOffer] = useState<CompatStatus>();
	const [installingUmu, setInstallingUmu] = useState(false);
	const umuAnswer = useRef<((go: boolean) => void) | undefined>(undefined);

	const answerUmu = (go: boolean) => {
		const resolve = umuAnswer.current;
		// Cleared first: closing the dialog answers again, with false
		umuAnswer.current = undefined;
		closeDialog("umu-dialog");
		resolve?.(go);
	};
	const offerUmu = async () => {
		if (await getUmuPrompted().catch(() => true)) return true;
		const status = await compatStatus().catch(() => undefined);
		if (!status || status.umu) return true;
		if (onAsk) {
			onAsk();
			return false;
		}
		setUmuOffer(status);
		return new Promise<boolean>((resolve) => {
			umuAnswer.current = resolve;
			openDialog("umu-dialog");
		});
	};
	const handleInstallUmu = async () => {
		setInstallingUmu(true);
		try {
			await installUmu();
			await setUmuPrompted().catch(() => {});
			answerUmu(true);
		} catch (err) {
			await showError(err, { defaultKey: "errors.umu.install_failed" });
		} finally {
			setInstallingUmu(false);
		}
	};

	const umuDialog = (
		<Dialog
			id="umu-dialog"
			width="md"
			title={t("compat.umu.offer.header")}
			description={t("compat.umu.offer.description")}
			dismissible={!installingUmu}
			onClose={() => answerUmu(false)}
		>
			{umuOffer && !pythonSupportsUmu(umuOffer.python) && (
				<span className="text-xs leading-4.5 text-fg-subtle">
					{t("compat.umu.needs_python")}
				</span>
			)}
			<div className="flex flex-row justify-end gap-2">
				<Button
					size="sm"
					disabled={installingUmu}
					onClick={async () => {
						await setUmuPrompted().catch(() => {});
						answerUmu(true);
					}}
				>
					{t("compat.umu.offer.direct")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					disabled={installingUmu || !pythonSupportsUmu(umuOffer?.python)}
					onClick={handleInstallUmu}
				>
					{installingUmu ? (
						<Spinner className="size-4 fill-on-accent text-on-accent/25" />
					) : (
						<RiDownloadLine />
					)}
					{t("compat.umu.offer.install", {
						version: umuOffer?.umuVersion ?? "",
					})}
				</Button>
			</div>
		</Dialog>
	);

	return { offerUmu, umuDialog };
};

export default useUmuOffer;
