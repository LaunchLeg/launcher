import {
	RiAddLine,
	RiExternalLinkLine,
	RiLinkUnlinkM,
	RiLoginBoxLine,
	RiRefreshLine,
	RiRestartLine,
} from "@remixicon/react";
import { relaunch } from "@tauri-apps/plugin-process";
import { type FormEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { useCloud } from "#components/providers/cloud.js";
import { useTimeAgo } from "#components/shell/games.js";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import {
	SettingField,
	SettingRow,
	SettingsSection,
} from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { canUse, openCloudPanel } from "#lib/cloud/client.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";

/**
 * The server that keeps saves and data for the player's other computers: its
 * address and connecting to it, then what it keeps. Acts right away, outside
 * the settings draft.
 */
const CloudSection = () => {
	const t = useTranslations();
	const timeAgo = useTimeAgo();
	const { errorText, showError } = useErrors();
	const cloud = useCloud();
	const { status, choices, error } = cloud;
	const [address, setAddress] = useState("");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const [note, setNote] = useState<string>();

	const act = async (work: () => Promise<unknown>) => {
		setBusy(true);
		setNote(undefined);
		try {
			await work();
		} catch (err) {
			await showError(err);
		} finally {
			setBusy(false);
		}
	};
	const submit = (work: () => Promise<unknown>) => (event: FormEvent) => {
		event.preventDefault();
		act(work);
	};

	const codeField = cloud.connecting && (
		<SettingField
			label={t("cloud.code.label")}
			hint={t("cloud.code.hint")}
			htmlFor="cloud-code"
		>
			<form
				className="flex flex-row gap-1.5"
				onSubmit={submit(async () => {
					await cloud.finish(code);
					setCode("");
				})}
			>
				<TextInput
					id="cloud-code"
					mono
					autoComplete="off"
					spellCheck={false}
					value={code}
					onChange={(event) => setCode(event.target.value)}
				/>
				<Button type="submit" disabled={busy || !code.trim()}>
					{t("cloud.code.finish")}
				</Button>
			</form>
		</SettingField>
	);

	if (!status && BRAND.cloudUrl)
		return (
			<SettingsSection
				title={t("cloud.title")}
				footer={note && <span role="status">{note}</span>}
			>
				<SettingRow
					label={t("cloud.server.label")}
					hint={t("cloud.sign_in.hint", {
						server: new URL(BRAND.cloudUrl).host,
					})}
				>
					<Button
						size="sm"
						variant="primary"
						disabled={busy}
						onClick={() => act(() => cloud.connect(BRAND.cloudUrl))}
					>
						<RiLoginBoxLine />
						{t("cloud.sign_in.button")}
					</Button>
				</SettingRow>
				{codeField}
			</SettingsSection>
		);

	if (!status)
		return (
			<SettingsSection
				title={t("cloud.title")}
				footer={note && <span role="status">{note}</span>}
			>
				<SettingField
					label={t("cloud.server.label")}
					hint={t("cloud.server.hint", { launcher: BRAND.name })}
					htmlFor="cloud-server"
				>
					<form
						className="flex flex-row gap-1.5"
						onSubmit={submit(() => cloud.connect(address))}
					>
						<TextInput
							id="cloud-server"
							inputMode="url"
							autoComplete="off"
							spellCheck={false}
							placeholder="https://cloud.example.com"
							value={address}
							onChange={(event) => setAddress(event.target.value)}
						/>
						<Button
							type="submit"
							variant="primary"
							disabled={busy || !address.trim()}
						>
							<RiLoginBoxLine />
							{t("cloud.connect")}
						</Button>
					</form>
				</SettingField>
				{codeField}
			</SettingsSection>
		);

	const signedOut = error?.key === "errors.cloud.signed_out";
	const { storage } = status;
	return (
		<SettingsSection
			title={t("cloud.title")}
			footer={note && <span role="status">{note}</span>}
		>
			<SettingRow
				label={t("cloud.server.label")}
				hint={
					<span className="wrap-anywhere">
						{[
							status.url,
							status.displayName
								? `${status.displayName} (@${status.username})`
								: `@${status.username}`,
							storage &&
								t("cloud.used", {
									used: bytesToSize(storage.usedBytes),
									quota: bytesToSize(storage.quotaBytes),
								}),
						]
							.filter(Boolean)
							.join(" · ")}
					</span>
				}
			>
				{leaving ? (
					<>
						<Button
							size="sm"
							variant="danger"
							disabled={busy}
							onClick={() =>
								act(async () => {
									const told = await cloud.disconnect();
									setLeaving(false);
									setNote(
										told
											? t("cloud.disconnected")
											: t("cloud.disconnected_here"),
									);
								})
							}
						>
							{t("common.confirm")}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setLeaving(false)}>
							{t("common.cancel")}
						</Button>
					</>
				) : (
					<>
						{signedOut ? (
							<Button
								size="sm"
								variant="primary"
								disabled={busy}
								onClick={() => act(() => cloud.connect(status.url))}
							>
								<RiLoginBoxLine />
								{t("cloud.reconnect")}
							</Button>
						) : (
							<Button
								size="sm"
								disabled={busy}
								onClick={() => act(openCloudPanel)}
							>
								<RiExternalLinkLine />
								{t("cloud.open_panel")}
							</Button>
						)}
						<Button size="sm" disabled={busy} onClick={() => setLeaving(true)}>
							<RiLinkUnlinkM />
							{t("cloud.disconnect")}
						</Button>
					</>
				)}
			</SettingRow>
			{codeField}
			<SettingRow
				label={t("cloud.sync.label")}
				hint={
					<span role="status" className="wrap-anywhere">
						{cloud.syncing ? (
							t("cloud.sync.now")
						) : error ? (
							<span className="text-danger-fg">{errorText(error)}</span>
						) : cloud.syncedAt ? (
							t("cloud.sync.last", { time: timeAgo(cloud.syncedAt) })
						) : undefined}
					</span>
				}
			>
				{cloud.restart && (
					<Button
						size="sm"
						variant="primary"
						disabled={busy}
						onClick={() => act(relaunch)}
					>
						<RiRestartLine />
						{t("settings.launcher.data.restart")}
					</Button>
				)}
				<Button
					size="sm"
					disabled={busy || cloud.syncing}
					onClick={() => cloud.sync()}
				>
					<RiRefreshLine />
					{t("cloud.sync.button")}
				</Button>
			</SettingRow>
			{canUse(status, "saves") && (
				<SettingRow
					label={t("cloud.saves.label")}
					hint={
						cloud.tooLarge
							? t("cloud.saves.too_large", { count: cloud.tooLarge })
							: t("cloud.saves.hint")
					}
					htmlFor="cloud-saves"
				>
					<Switch
						id="cloud-saves"
						checked={choices.saves}
						onCheckedChange={(on) => act(() => cloud.choose("saves", on))}
					/>
				</SettingRow>
			)}
			{canUse(status, "data") && (
				<SettingRow
					label={t("cloud.data.label")}
					hint={t("cloud.data.hint")}
					htmlFor="cloud-data"
				>
					<Switch
						id="cloud-data"
						checked={choices.data}
						onCheckedChange={(on) => act(() => cloud.choose("data", on))}
					/>
				</SettingRow>
			)}
			{cloud.waiting.length > 0 && (
				<div className="flex flex-col gap-2 px-3 py-2">
					<span className="text-[13px] text-fg">
						{t("cloud.registries.label")}
					</span>
					<span className="text-xs leading-4.5 text-fg-subtle">
						{t("cloud.registries.hint")}
					</span>
					<ul className="flex flex-col gap-2">
						{cloud.waiting.map((registry) => (
							<li
								key={registry.url}
								className="flex flex-row flex-wrap items-center justify-between gap-x-6 gap-y-1.5"
							>
								<div className="flex min-w-0 flex-col gap-0.5">
									<span className="text-[13px] wrap-anywhere text-fg">
										{registry.name}
									</span>
									<span className="font-mono text-xs wrap-anywhere text-fg-subtle">
										{registry.url}
									</span>
								</div>
								<div className="flex flex-row gap-1.5">
									<Button
										size="sm"
										disabled={busy}
										aria-label={t("cloud.registries.add", {
											name: registry.name,
										})}
										onClick={() => act(() => cloud.addWaiting(registry))}
									>
										<RiAddLine />
										{t("settings.launcher.registry.add.button")}
									</Button>
									<Button
										size="sm"
										variant="ghost"
										disabled={busy}
										onClick={() => act(() => cloud.ignoreWaiting(registry))}
									>
										{t("cloud.registries.ignore")}
									</Button>
								</div>
							</li>
						))}
					</ul>
				</div>
			)}
		</SettingsSection>
	);
};

export default CloudSection;
