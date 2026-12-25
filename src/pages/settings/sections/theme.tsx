import { RiDeleteBinLine, RiFolderOpenLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { SettingRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { getTheme, installTheme, removeTheme } from "#lib/settings/theme.js";

/**
 * The user's own theme (see lib/settings/theme): pick a CSS file or go back to
 * the launcher's look. Both act right away, outside the settings draft.
 */
const ThemeRow = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [name, setName] = useState<string>();
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		getTheme()
			.then(setName)
			.catch(() => {});
	}, []);

	const run = async (action: () => Promise<void>) => {
		setBusy(true);
		try {
			await action();
		} catch (err) {
			await showError(err);
		} finally {
			setBusy(false);
		}
	};

	const handlePick = () =>
		run(async () => {
			const path = await open({
				multiple: false,
				directory: false,
				filters: [{ name: "CSS", extensions: ["css"] }],
			});
			if (path) setName(await installTheme(path));
		});

	const handleRemove = () =>
		run(async () => {
			await removeTheme();
			setName(undefined);
		});

	return (
		<SettingRow
			label={t("settings.launcher.theme.label")}
			hint={t("settings.launcher.theme.hint")}
		>
			<div className="flex min-w-0 items-center gap-2">
				{name && (
					<span
						className="max-w-40 truncate text-xs text-fg-muted"
						title={name}
					>
						{name}
					</span>
				)}
				<Button
					variant="secondary"
					size="sm"
					disabled={busy}
					onClick={handlePick}
				>
					<RiFolderOpenLine className="size-4" />
					{t("settings.launcher.theme.choose")}
				</Button>
				{name && (
					<Button
						variant="secondary"
						size="sm"
						disabled={busy}
						onClick={handleRemove}
					>
						<RiDeleteBinLine className="size-4" />
						{t("settings.launcher.theme.remove")}
					</Button>
				)}
			</div>
		</SettingRow>
	);
};

export default ThemeRow;
