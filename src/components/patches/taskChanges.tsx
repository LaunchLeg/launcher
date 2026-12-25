import { RiErrorWarningLine } from "@remixicon/react";
import type { ReactNode } from "react";
import { useTranslations } from "use-intl";
import ScriptText from "#components/patches/scriptText.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import type {
	Difference,
	FileChange,
	TaskPreview,
} from "#lib/patches/preview.js";

const Note = ({ children }: { children: ReactNode }) => (
	<span className="text-[13px] leading-5 text-fg-subtle">{children}</span>
);

const sizes = ({ before, after }: FileChange) => {
	const [from, to] = [before, after].map((size) =>
		size === null ? undefined : bytesToSize(size),
	);
	return from && to && from !== to ? `${from} → ${to}` : (to ?? from);
};

const FileLine = ({ change }: { change: FileChange }) => {
	const t = useTranslations();
	const size = sizes(change);
	return (
		<li className="flex flex-row items-baseline gap-2 text-[13px] leading-5">
			<span className="shrink-0 text-fg-subtle">
				{t(`settings.instance.patches.kind.${change.kind}`)}
			</span>
			<span className="min-w-0 flex-1 font-mono text-xs break-all text-fg">
				{change.path}
				{change.to && ` → ${change.to}`}
			</span>
			{size && (
				<span className="shrink-0 text-xs text-fg-faint tabular-nums">
					{size}
				</span>
			)}
		</li>
	);
};

const DifferenceLines = ({ difference }: { difference: Difference }) => {
	const t = useTranslations();
	const { before, after, line } = difference;
	return (
		<li className="flex flex-col gap-0.5 px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap break-all">
			{line !== null && (
				<span className="text-fg-faint">
					{t("settings.instance.patches.line", { line })}
				</span>
			)}
			{before && (
				<del className="text-danger-fg no-underline">
					<span className="sr-only">
						{t("settings.instance.patches.before")}{" "}
					</span>
					{before}
				</del>
			)}
			{after && (
				<ins className="text-accent-300 no-underline">
					<span className="sr-only">
						{t("settings.instance.patches.after")}{" "}
					</span>
					{after}
				</ins>
			)}
		</li>
	);
};

/** What one task of a patch would do, see lib/patches/preview. */
const TaskChanges = ({ preview }: { preview: TaskPreview }) => {
	const t = useTranslations();
	const { errorText } = useErrors();

	if (preview.type === "unknown")
		return <Note>{t("errors.patch.unsupported", { type: preview.kind })}</Note>;
	if (preview.type === "script")
		return preview.content === null ? (
			<Note>{t("settings.instance.patches.other_system")}</Note>
		) : (
			<>
				<Note>{t("settings.instance.patches.script")}</Note>
				<ScriptText script={preview.script} content={preview.content} />
			</>
		);

	if (preview.type === "program")
		return preview.files === null ? (
			<Note>{t("settings.instance.patches.other_system")}</Note>
		) : (
			<>
				<Note>
					{preview.files.length === 1
						? t("settings.instance.patches.program")
						: t("settings.instance.patches.program_found")}
				</Note>
				<ul className="font-mono text-xs leading-5 break-all text-fg">
					{preview.files.map((file) => (
						<li key={file}>{[file, ...preview.args].join(" ")}</li>
					))}
				</ul>
			</>
		);

	const { files, fileCount, differences, count, skipped, error } =
		preview.changes;
	if (error)
		return (
			<span className="flex flex-row gap-2 text-[13px] leading-5 text-danger-fg">
				<RiErrorWarningLine className="mt-0.5 size-4 shrink-0" />
				<span className="min-w-0 break-words">
					{errorText(toLauncherError(error))}
				</span>
			</span>
		);
	if (!files.length)
		return (
			<Note>
				{preview.file && (
					<span className="font-mono text-xs break-all text-fg">
						{preview.file}
						{": "}
					</span>
				)}
				{skipped
					? t("settings.instance.patches.skipped")
					: t("settings.instance.patches.none")}
			</Note>
		);
	return (
		<>
			<ul className="flex flex-col gap-0.5">
				{files.map((change) => (
					<FileLine
						key={`${change.kind}|${change.path}|${change.to}`}
						change={change}
					/>
				))}
			</ul>
			{fileCount > files.length && (
				<Note>
					{t("settings.instance.patches.more_files", {
						count: fileCount - files.length,
					})}
				</Note>
			)}
			{!!differences.length && (
				<>
					<Note>{t("settings.instance.patches.count", { count })}</Note>
					<ul
						// biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls by keyboard
						tabIndex={0}
						className="flex max-h-56 flex-col divide-y divide-line-soft overflow-auto rounded-field border border-line-field bg-well"
					>
						{differences.map((difference, index) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, and the same text can change twice
							<DifferenceLines key={index} difference={difference} />
						))}
					</ul>
				</>
			)}
		</>
	);
};

export default TaskChanges;
