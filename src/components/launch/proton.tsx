import { RiRefreshLine } from "@remixicon/react";
import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import Spinner from "#components/ui/spinner.js";
import { useErrors } from "#lib/core/hooks.js";
import type { MessageKey } from "#lib/core/i18n.js";
import {
	type CompatStatus,
	inspectTool,
	type ToolInfo,
	type ToolSource,
} from "#lib/launch/compat.js";

// Picks "Custom folder..." in the list; never a real path
const CUSTOM = "\u0000custom";

interface ProtonPickerProps {
	id?: string;
	// The chosen build's folder; empty for the first option
	value: string;
	onChange: (path: string) => void;
	// The first option: "Automatic (...)" or "Launcher default (...)"
	emptyLabel: string;
	status: CompatStatus | undefined;
	loading: boolean;
	onRefresh: () => void;
	disabled?: boolean;
}

const SOURCE_KEYS: Record<ToolSource, MessageKey> = {
	steam: "compat.source.steam",
	compatibilitytools: "compat.source.compatibilitytools",
	system: "compat.source.system",
	heroic: "compat.source.heroic",
	lutris: "compat.source.lutris",
	custom: "compat.source.custom",
};

/**
 * Chooses a Proton build: one the launcher found, or any folder holding one.
 * A chosen build that is gone stays listed, marked missing, so nothing moves
 * to another version without the user seeing it.
 */
const ProtonPicker = ({
	id,
	value,
	onChange,
	emptyLabel,
	status,
	loading,
	onRefresh,
	disabled,
}: ProtonPickerProps) => {
	const t = useTranslations();
	const { showError } = useErrors();
	// A chosen folder that is not among the builds found: looked at on its own
	const [extra, setExtra] = useState<ToolInfo | null>();

	const tools = status?.tools ?? [];
	const listed = !value || tools.some((tool) => tool.path === value);

	useEffect(() => {
		if (listed || loading) {
			setExtra(undefined);
			return;
		}
		let current = true;
		inspectTool(value)
			.then((tool) => current && setExtra(tool))
			.catch(() => current && setExtra(null));
		return () => {
			current = false;
		};
	}, [value, listed, loading]);

	const label = (tool: ToolInfo) =>
		`${tool.name} · ${t(SOURCE_KEYS[tool.source])}`;

	const options = [
		{ value: "", label: emptyLabel },
		...tools.map((tool) => ({ value: tool.path, label: label(tool) })),
		...(!listed
			? [
					{
						value,
						label: extra
							? label(extra)
							: extra === null
								? t("compat.proton.missing", { path: value })
								: value,
					},
				]
			: []),
		{ value: CUSTOM, label: t("compat.proton.custom") },
	];

	const pickFolder = async () => {
		const chosen = await open({
			directory: true,
			defaultPath: value || undefined,
			title: t("compat.proton.custom_title"),
		});
		if (typeof chosen !== "string") return;
		try {
			const tool = await inspectTool(chosen);
			onChange(tool.path);
		} catch (err) {
			await showError(err, { defaultKey: "errors.proton.invalid_tool" });
		}
	};

	return (
		<div className="flex flex-row items-center gap-1.5">
			<Select
				id={id}
				className="w-72"
				value={value}
				options={options}
				disabled={disabled || loading}
				onChange={(next) => {
					if (next === CUSTOM) pickFolder();
					else onChange(next);
				}}
			/>
			<Button
				variant="ghost"
				size="icon"
				title={t("compat.proton.refresh")}
				aria-label={t("compat.proton.refresh")}
				disabled={loading}
				onClick={onRefresh}
			>
				{loading ? (
					<Spinner className="size-4 fill-spinner text-spinner-track" />
				) : (
					<RiRefreshLine />
				)}
			</Button>
		</div>
	);
};

/** The name of the build "Automatic" picks, for labels. */
const automaticName = (status: CompatStatus | undefined) =>
	status?.tools.find((tool) => tool.path === status.automatic)?.name;

export { automaticName };
export default ProtonPicker;
