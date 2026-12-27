import { RiAddLine, RiArrowRightLine, RiFileCodeLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { GuideButton } from "#components/providers/guide.js";
import { useRegistry } from "#components/providers/registry.js";
import RegistryCount from "#components/settings/registryCount.js";
import SkippedEntries from "#components/settings/skippedEntries.js";
import Button from "#components/ui/button.js";
import Dialog, { closeDialog, openDialog } from "#components/ui/dialog.js";
import { TextInput } from "#components/ui/field.js";
import Spinner from "#components/ui/spinner.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	isInsecureRegistryUrl,
	readRegistryFile,
	readTypedRegistry,
} from "#lib/data/registry.js";
import type { RegistryDetails } from "#schema/registry.js";

interface AddRegistryProps {
	id: string;
	// A file to start with: it opens by itself then
	file?: string;
	onClose?: () => void;
}

type FetchState = "idle" | "fetching" | "error" | "ready";

/**
 * Asks for a registry's address or a JSON file on disk, shows what it holds,
 * and adds it. Open it with `openDialog(id)`.
 */
const AddRegistryDialog = ({ id, file, onClose }: AddRegistryProps) => {
	const { registries, add } = useRegistry();
	const t = useTranslations();
	const { errorText, showError } = useErrors();

	const [registryUrl, setRegistryUrl] = useState("");
	// Why the file or the address can't be added
	const [loadError, setLoadError] = useState<string | null>(null);
	const [fetchState, setFetchState] = useState<FetchState>("idle");
	const [previewData, setPreviewData] = useState<RegistryDetails | null>(null);
	const [saving, setSaving] = useState(false);

	const load = async (read: () => Promise<RegistryDetails>) => {
		setFetchState("fetching");
		setPreviewData(null);
		setLoadError(null);
		try {
			setPreviewData(await read());
			setFetchState("ready");
		} catch (err) {
			setLoadError(errorText(err));
			setFetchState("error");
		}
	};

	const handlePickFile = async () => {
		const path = await open({
			multiple: false,
			directory: false,
			filters: [{ name: "JSON", extensions: ["json"] }],
		});
		if (!path) return;
		setRegistryUrl(path);
		// Picking a file lets the launcher read it, now and after a restart
		await load(() => readRegistryFile(path));
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: once per file
	useEffect(() => {
		if (!file) return;
		openDialog(id);
		setRegistryUrl(file);
		load(() => readRegistryFile(file));
	}, [file]);

	const handleFetch = async () => {
		if (registryUrl.trim()) await load(() => readTypedRegistry(registryUrl));
	};

	const handleAdd = async () => {
		if (!previewData) return;
		setSaving(true);
		try {
			await add(previewData);
			closeDialog(id);
		} catch (err) {
			await showError(err, { defaultKey: "errors.registry.save_failed" });
		} finally {
			setSaving(false);
		}
	};

	const isAlreadyAdded = previewData
		? registries.some((r) => r.id === previewData.id)
		: false;

	return (
		<Dialog
			id={id}
			title={t("settings.launcher.registry.add.header")}
			description={t("settings.launcher.registry.add.description")}
			onClose={() => {
				setPreviewData(null);
				setRegistryUrl("");
				setLoadError(null);
				setFetchState("idle");
				onClose?.();
			}}
		>
			<div className="flex flex-col gap-1.5">
				<div className="flex flex-row gap-1.5">
					<TextInput
						id={`${id}-url`}
						className="min-w-0"
						mono
						spellCheck={false}
						placeholder="https://example.com/registry.json"
						aria-label={t("settings.launcher.registry.add.description")}
						value={registryUrl}
						onChange={(e) => {
							setRegistryUrl(e.target.value);
							setLoadError(null);
							setFetchState("idle");
							setPreviewData(null);
						}}
						onKeyDown={(e) => {
							if (e.key === "Enter") handleFetch();
						}}
						trailing={
							<Button
								variant="ghost"
								size="icon"
								className="size-7!"
								title={t("settings.launcher.registry.add.hint")}
								aria-label={t("settings.launcher.registry.add.hint")}
								onClick={handleFetch}
								disabled={!registryUrl.trim() || fetchState === "fetching"}
							>
								{fetchState === "fetching" ? (
									<Spinner className="size-4 fill-spinner text-spinner-track" />
								) : (
									<RiArrowRightLine />
								)}
							</Button>
						}
					/>
					<Button
						variant="secondary"
						size="icon"
						className="shrink-0"
						title={t("settings.launcher.registry.add.file")}
						aria-label={t("settings.launcher.registry.add.file")}
						onClick={handlePickFile}
						disabled={fetchState === "fetching"}
					>
						<RiFileCodeLine />
					</Button>
				</div>
				{fetchState === "ready" && previewData && (
					<div className="flex flex-col gap-0.5 rounded-inset border border-line bg-tint-faint px-3 py-2">
						<span className="text-[13px] text-fg">{previewData.name}</span>
						{previewData.description && (
							<span className="text-xs leading-4.5 text-fg-subtle">
								{previewData.description}
							</span>
						)}
						<span className="text-xs text-fg-faint">
							<RegistryCount registry={previewData} />
						</span>
						<SkippedEntries registry={previewData} />
						{previewData.url && isInsecureRegistryUrl(previewData.url) && (
							<span className="text-xs text-warning">
								{t("settings.launcher.registry.add.insecure")}
							</span>
						)}
						{isAlreadyAdded && (
							<span className="text-xs text-warning">
								{t("settings.launcher.registry.add.already_added")}
							</span>
						)}
					</div>
				)}
				{fetchState === "error" && (
					<span className="px-0.5 text-xs wrap-anywhere text-danger-fg">
						{loadError}
					</span>
				)}
			</div>
			<div className="flex flex-row items-center justify-between gap-3">
				<GuideButton guide="registry" />
				<Button
					variant="primary"
					size="sm"
					disabled={
						fetchState !== "ready" || !previewData || isAlreadyAdded || saving
					}
					onClick={handleAdd}
				>
					{saving ? (
						<Spinner className="size-4 fill-on-accent text-on-accent/25" />
					) : (
						<RiAddLine className="size-4" />
					)}
					{t("settings.launcher.registry.add.button")}
				</Button>
			</div>
		</Dialog>
	);
};

export default AddRegistryDialog;
