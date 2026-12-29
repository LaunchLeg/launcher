import { useRef, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import type { AskedMod, ModsAnswer } from "#lib/mods/launchConsent.js";

const DIALOG = "launch-mods-dialog";

/**
 * Before a launch, asks about launch mods the registry added or changed (see
 * lib/mods/launchConsent). `askMods` resolves undefined when the question is
 * closed: nothing launches. `modsDialog` is the question, to render with the
 * page. With `onAsk` it is called in place of the question, and nothing
 * launches.
 */
const useModsOffer = (onAsk?: () => void) => {
	const t = useTranslations();
	const [asked, setAsked] = useState<{ app: string; mods: AskedMod[] }>();
	const answer = useRef<((answer: ModsAnswer) => void) | undefined>(undefined);

	const decide = (picked: ModsAnswer) => {
		const resolve = answer.current;
		// Cleared first: closing the dialog answers again, with nothing
		answer.current = undefined;
		closeDialog(DIALOG);
		resolve?.(picked);
	};
	const askMods = async (app: string, mods: AskedMod[]) => {
		if (onAsk) {
			onAsk();
			return undefined;
		}
		setAsked({ app, mods });
		return new Promise<ModsAnswer>((resolve) => {
			answer.current = resolve;
			openDialog(DIALOG);
		});
	};

	const modsDialog = (
		<Dialog
			id={DIALOG}
			width="md"
			title={t("launch.mods.title")}
			description={asked && t("launch.mods.description", { app: asked.app })}
			onClose={() => decide(undefined)}
		>
			<ul className="flex flex-col gap-2">
				{asked?.mods.map((mod) => (
					<li
						key={mod.id}
						className="flex flex-row items-start justify-between gap-3 text-[13px]"
					>
						<div className="flex min-w-0 flex-col">
							<span className="break-words text-fg">{mod.name}</span>
							{mod.hosts.length > 0 && (
								<span className="text-xs break-all text-fg-subtle">
									{t("launch.mods.from", { hosts: mod.hosts.join(", ") })}
								</span>
							)}
						</div>
						<span className="shrink-0 text-xs text-fg-muted">
							{t(`launch.mods.${mod.reason}`)}
						</span>
					</li>
				))}
			</ul>
			<span className="text-xs leading-4.5 text-fg-subtle">
				{t("launch.mods.hint")}
			</span>
			<div className="flex flex-row flex-wrap justify-end gap-2">
				<Button size="sm" onClick={() => decide("without")}>
					{t("launch.mods.without")}
				</Button>
				<Button variant="primary" size="sm" onClick={() => decide("allow")}>
					{t("launch.mods.allow")}
				</Button>
			</div>
		</Dialog>
	);

	return { askMods, modsDialog };
};

export default useModsOffer;
