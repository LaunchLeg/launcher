import { RiFileDownloadLine } from "@remixicon/react";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import AddRegistryDialog from "#components/dialogs/addRegistry.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { readProfileFile } from "#lib/mods/profiles.js";
import { isJson, useDropTarget, watchFileDrops } from "#lib/system/fileDrop.js";

/**
 * Shows that a file held over the window can be dropped, and opens a dropped
 * registry to look at before it is added. Mounted once, in the app.
 */
const FileDrop = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [over, setOver] = useState<string>();
	const [registry, setRegistry] = useState<string>();
	const latest = useRef(showError);
	latest.current = showError;

	useEffect(() => watchFileDrops(setOver, (err) => latest.current(err)), []);
	useDropTarget({
		accepts: isJson,
		onDrop: async (path) => {
			// The mods page of its game takes those
			if (await readProfileFile(path))
				await showError("errors.mod_profile.dropped");
			else if (BRAND.customRegistries) setRegistry(path);
			return true;
		},
	});

	return (
		<>
			{over && (
				<div
					role="status"
					className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-canvas/80 p-6"
				>
					<div className="flex max-w-md flex-col items-center gap-3 rounded-dialog border border-dashed border-highlight bg-surface px-8 py-6 text-center">
						<RiFileDownloadLine className="size-8 text-highlight" />
						<span className="text-sm wrap-anywhere text-fg">
							{t("drop.open", { file: over.split(/[\\/]/).pop() ?? over })}
						</span>
						<span className="text-xs text-fg-subtle">{t("drop.hint")}</span>
					</div>
				</div>
			)}
			{registry && (
				<AddRegistryDialog
					id="dropped-registry-dialog"
					file={registry}
					onClose={() => setRegistry(undefined)}
				/>
			)}
		</>
	);
};

export default FileDrop;
