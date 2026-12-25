import {
	RiArrowGoBackLine,
	RiCloseLine,
	RiErrorWarningLine,
	RiFileWarningLine,
	RiForbidLine,
	RiSortAsc,
	RiStackLine,
} from "@remixicon/react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { openDialog } from "#components/ui/dialog.js";
import { Notice } from "#components/ui/settings.js";
import type { ProfileIssue } from "#lib/mods/profiles.js";
import type { LeftFiles } from "#lib/mods/takeOut.js";
import { ORDER_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/order.js";
import { PROFILES_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/profiles.js";

// Files named in a notice; the rest are counted
const SHOWN = 8;

interface ModToolsProps {
	disabled: boolean;
	// Turns every mod off in the draft; not set when none is on
	onAllOff?: () => void;
	// The mods as they were before that; not set when nothing was kept
	onBack?: () => void;
	// Keeps the mods as they are now
	onForget: () => void;
}

/** What acts on all of the mods at once. */
const ModTools = ({ disabled, onAllOff, onBack, onForget }: ModToolsProps) => {
	const t = useTranslations();
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-row flex-wrap gap-1.5">
				<Button size="sm" onClick={() => openDialog(PROFILES_DIALOG)}>
					<RiStackLine />
					{t("settings.mods.profiles.title")}
				</Button>
				<Button size="sm" onClick={() => openDialog(ORDER_DIALOG)}>
					<RiSortAsc />
					{t("settings.mods.order.title")}
				</Button>
				<Button
					size="sm"
					disabled={disabled || !onAllOff}
					title={t("settings.mods.all_off.hint")}
					onClick={onAllOff}
				>
					<RiForbidLine />
					{t("settings.mods.all_off.button")}
				</Button>
			</div>
			{onBack && (
				<Notice
					icon={<RiArrowGoBackLine />}
					action={
						<div className="flex flex-row gap-1.5">
							<Button size="sm" disabled={disabled} onClick={onBack}>
								{t("settings.mods.all_off.back")}
							</Button>
							<Button
								size="sm"
								variant="ghost"
								disabled={disabled}
								onClick={onForget}
							>
								{t("settings.mods.all_off.forget")}
							</Button>
						</div>
					}
				>
					{t("settings.mods.all_off.done")}
				</Notice>
			)}
		</div>
	);
};

const FileList = ({ files }: { files: string[] }) => {
	const t = useTranslations();
	return (
		<ul className="mt-1 flex flex-col font-mono text-[11px] leading-4.5 text-fg-subtle">
			{files.slice(0, SHOWN).map((file) => (
				<li key={file} className="break-all">
					{file}
				</li>
			))}
			{files.length > SHOWN && (
				<li className="font-body">
					{t("settings.mods.left.more", { count: files.length - SHOWN })}
				</li>
			)}
		</ul>
	);
};

const CloseButton = ({ onClose }: { onClose: () => void }) => {
	const t = useTranslations();
	return (
		<Button size="sm" variant="ghost" onClick={onClose}>
			<RiCloseLine />
			{t("settings.mods.left.close")}
		</Button>
	);
};

/** The files that stayed in the game folder after mods were turned off. */
const LeftNotice = ({
	left,
	disabled,
	onVerify,
	onClose,
}: {
	left: LeftFiles;
	disabled: boolean;
	onVerify: () => void;
	onClose: () => void;
}) => {
	const t = useTranslations();
	return (
		<div role="status">
			<Notice
				icon={<RiFileWarningLine />}
				action={
					<div className="flex flex-row gap-1.5">
						{left.replaced.length > 0 && (
							<Button size="sm" disabled={disabled} onClick={onVerify}>
								{t("settings.instance.verify")}
							</Button>
						)}
						<CloseButton onClose={onClose} />
					</div>
				}
			>
				{left.replaced.length > 0 && (
					<>
						{t("settings.mods.left.replaced", { count: left.replaced.length })}
						<FileList files={left.replaced} />
					</>
				)}
				{left.changed.length > 0 && (
					<div className={left.replaced.length ? "mt-2" : ""}>
						{t("settings.mods.left.changed", { count: left.changed.length })}
						<FileList files={left.changed} />
					</div>
				)}
			</Notice>
		</div>
	);
};

/** What of a mod profile this instance could not take. */
const IssuesNotice = ({
	name,
	issues,
	onClose,
}: {
	name: string;
	issues: ProfileIssue[];
	onClose: () => void;
}) => {
	const t = useTranslations();
	const text = (issue: ProfileIssue): ReactNode => {
		switch (issue.kind) {
			case "version":
				return t("settings.mods.issue.version", {
					name: issue.name,
					version: issue.version,
				});
			case "setting":
				return t("settings.mods.issue.setting", {
					name: issue.name,
					setting: issue.setting,
				});
			case "custom":
				return issue.url
					? t("settings.mods.issue.custom_url", {
							name: issue.name,
							url: issue.url,
						})
					: t("settings.mods.issue.custom", { name: issue.name });
			default:
				return t(`settings.mods.issue.${issue.kind}`, { name: issue.name });
		}
	};
	return (
		<div role="status">
			<Notice
				icon={<RiErrorWarningLine />}
				action={<CloseButton onClose={onClose} />}
			>
				{t("settings.mods.issue.header", { name })}
				<ul className="mt-1 list-disc ps-4 text-xs leading-4.5 text-fg-subtle select-text">
					{issues.map((issue, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the list never changes
						<li key={index} className="break-words">
							{text(issue)}
						</li>
					))}
				</ul>
			</Notice>
		</div>
	);
};

export { IssuesNotice, LeftNotice };
export default ModTools;
