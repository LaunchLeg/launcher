import { RiDeleteBinLine, RiDownloadCloud2Line } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import ProtonPicker, { automaticName } from "#components/launch/proton.js";
import Button from "#components/ui/button.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	installScout,
	installUmu,
	pythonSupportsUmu,
	type RuntimeStatus,
	removeScout,
	removeUmu,
	type ScoutProgress,
	type useCompatStatus,
} from "#lib/launch/compat.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";

type Compat = ReturnType<typeof useCompatStatus>;

/** What runs games on Linux: Proton, umu-launcher and the Steam Linux Runtime. */
const CompatSections = ({
	draft,
	compat,
}: {
	draft: LauncherDraft;
	compat: Compat;
}) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [umuBusy, setUmuBusy] = useState(false);
	const [scoutBusy, setScoutBusy] = useState(false);
	const [scoutProgress, setScoutProgress] = useState<ScoutProgress>();

	// umu-launcher acts right away, like the registries
	const handleUmu = async (action: () => Promise<unknown>) => {
		setUmuBusy(true);
		try {
			await action();
		} catch (err) {
			await showError(err, { defaultKey: "errors.umu.install_failed" });
		} finally {
			setUmuBusy(false);
			await compat.refresh();
		}
	};

	const umu = compat.status?.umu;
	const umuVersion = compat.status?.umuVersion ?? "";
	const pythonOk = pythonSupportsUmu(compat.status?.python);
	const umuHint =
		umu?.source === "system"
			? t("compat.umu.system", { path: umu.path })
			: umu?.source === "managed"
				? t("compat.umu.managed", { version: umu.version ?? "" })
				: pythonOk || !compat.status
					? t("compat.umu.none")
					: t("compat.umu.needs_python");
	const automatic = automaticName(compat.status);

	// The launcher's scout runtime, downloaded or removed right away
	const handleScout = async (install: boolean) => {
		setScoutBusy(true);
		try {
			if (install) await installScout(setScoutProgress);
			else await removeScout();
		} catch (err) {
			await showError(err, {
				defaultKey: install
					? "errors.runtime.install_failed"
					: "errors.runtime.remove_failed",
			});
		} finally {
			setScoutBusy(false);
			setScoutProgress(undefined);
			await compat.refresh();
		}
	};
	const scout = compat.status?.scout;
	const scoutLabel = scoutProgress?.unpacking
		? t("compat.runtime.scout.unpacking")
		: scoutProgress?.total
			? t("compat.runtime.scout.progress", {
					percent: Math.floor(
						(scoutProgress.downloaded * 100) / scoutProgress.total,
					),
				})
			: t("compat.runtime.scout.download");
	// Where a native game asking for the runtime gets it from
	const runtimeHint = ({ kind, provider, path }: RuntimeStatus) => {
		switch (provider) {
			case "steam":
				return t("compat.runtime.provider.steam", { path: path ?? "" });
			case "steamScript":
				return t("compat.runtime.provider.steam_script", { path: path ?? "" });
			case "umu":
				return t("compat.runtime.provider.umu");
			case "launcher":
				return t("compat.runtime.provider.launcher", {
					version: scout?.version ?? "",
				});
			default:
				return kind === "scout"
					? t("compat.runtime.provider.scout_none")
					: t("compat.runtime.provider.none");
		}
	};

	if (!compat.linux) return null;

	return (
		<>
			{/* Windows games on Linux run through Proton */}
			<SettingsSection
				title={t("compat.section.header")}
				footer={t("compat.section.hint")}
			>
				<SettingRow
					label={t("compat.proton.default_label")}
					hint={
						compat.status && !compat.status.tools.length
							? t("compat.proton.none_found")
							: t("compat.proton.default_hint")
					}
					htmlFor="launcher-proton"
				>
					<ProtonPicker
						id="launcher-proton"
						value={draft.value("protonTool")}
						onChange={(path) => draft.set("protonTool", path)}
						emptyLabel={
							automatic
								? t("compat.proton.automatic_named", { name: automatic })
								: t("compat.proton.automatic")
						}
						status={compat.status}
						loading={compat.loading}
						onRefresh={compat.refresh}
					/>
				</SettingRow>
				<SettingRow label={t("compat.umu.label")} hint={umuHint}>
					{umu?.source === "managed" && (
						<Button
							variant="ghost"
							size="sm"
							disabled={umuBusy}
							onClick={() => handleUmu(removeUmu)}
						>
							<RiDeleteBinLine className="size-4" />
							{t("compat.umu.remove")}
						</Button>
					)}
					{umu?.source !== "system" && (!umu || umu.version !== umuVersion) && (
						<Button
							variant="secondary"
							size="sm"
							disabled={umuBusy || compat.loading || !pythonOk}
							onClick={() => handleUmu(installUmu)}
						>
							{umuBusy ? (
								<Spinner className="size-4 fill-spinner text-spinner-track" />
							) : (
								<RiDownloadCloud2Line className="size-4" />
							)}
							{umu
								? t("compat.umu.update", { version: umuVersion })
								: t("compat.umu.install", { version: umuVersion })}
						</Button>
					)}
				</SettingRow>
			</SettingsSection>

			{/* Native Linux games whose registry asks for a Steam Linux Runtime */}
			{!!compat.status?.runtimes.length && (
				<SettingsSection
					title={t("compat.runtime.header")}
					footer={t("compat.runtime.hint")}
				>
					{compat.status.runtimes.map((runtime) => (
						<SettingRow
							key={runtime.kind}
							label={t(`compat.runtime.kind.${runtime.kind}`)}
							hint={runtimeHint(runtime)}
						>
							{runtime.kind === "scout" && scout && (
								<Button
									variant="ghost"
									size="sm"
									disabled={scoutBusy}
									onClick={() => handleScout(false)}
								>
									<RiDeleteBinLine className="size-4" />
									{t("compat.runtime.scout.remove")}
								</Button>
							)}
							{runtime.kind === "scout" && !runtime.provider && (
								<Button
									variant="secondary"
									size="sm"
									disabled={scoutBusy || compat.loading}
									onClick={() => handleScout(true)}
								>
									{scoutBusy ? (
										<Spinner className="size-4 fill-spinner text-spinner-track" />
									) : (
										<RiDownloadCloud2Line className="size-4" />
									)}
									{scoutLabel}
								</Button>
							)}
						</SettingRow>
					))}
				</SettingsSection>
			)}
		</>
	);
};

export default CompatSections;
