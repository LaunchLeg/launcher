import { RiErrorWarningLine, RiPlayLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { bytesToSize } from "#lib/core/utils.js";
import { type Program, suggestedProgram } from "#lib/patches/program.js";

interface ProgramReviewProps {
	/** The registry names the file; otherwise the launcher found these. */
	named: boolean;
	programs: Program[];
	args: string[];
	registryName?: string;
	/** Runs the picked program, or none when the user declines. */
	onAnswer: (program: Program | undefined) => void;
}

/** Asks before a registry's program runs, and which one when it was found. */
const ProgramReview = ({
	named,
	programs,
	args,
	registryName,
	onAnswer,
}: ProgramReviewProps) => {
	const t = useTranslations();
	const [path, setPath] = useState(suggestedProgram(programs)?.path);
	const picked = programs.find((program) => program.path === path);

	return (
		<>
			<div className="flex flex-row gap-2.5 rounded-field border border-warning/40 bg-warning/10 px-3 py-2.5 text-[13px] leading-5 text-fg">
				<RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning" />
				<span>{t("programs.review.warning")}</span>
			</div>
			{!named && (
				<div className="flex flex-col gap-1.5">
					<Select
						aria-label={t("programs.review.file")}
						value={path}
						options={programs.map((program) => ({
							value: program.path,
							label: program.path,
							description: bytesToSize(program.size),
						}))}
						onChange={setPath}
					/>
					<span className="text-xs text-fg-subtle">
						{t("programs.review.found")}
					</span>
				</div>
			)}
			<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] leading-5">
				{registryName && (
					<>
						<dt className="text-fg-subtle">{t("scripts.review.registry")}</dt>
						<dd className="text-fg">{registryName}</dd>
					</>
				)}
				{named && picked && (
					<>
						<dt className="text-fg-subtle">{t("programs.review.file")}</dt>
						<dd className="min-w-0 font-mono text-xs leading-5 break-all text-fg">
							{picked.path} ({bytesToSize(picked.size)})
						</dd>
					</>
				)}
				{!!args.length && (
					<>
						<dt className="text-fg-subtle">{t("scripts.review.args")}</dt>
						<dd className="min-w-0 font-mono text-xs leading-5 break-all text-fg">
							{args.join(" ")}
						</dd>
					</>
				)}
			</dl>
			{picked && picked.content !== null && (
				<pre
					// biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls by keyboard
					tabIndex={0}
					className="max-h-72 overflow-auto rounded-field border border-line-field bg-well p-3 font-mono text-xs leading-5 whitespace-pre text-fg-soft"
				>
					{picked.content}
				</pre>
			)}
			<div className="flex flex-row items-center justify-between gap-3">
				<span className="text-xs text-fg-subtle">
					{t("programs.review.every_time")}
				</span>
				<div className="flex shrink-0 flex-row gap-2">
					<Button onClick={() => onAnswer(undefined)}>
						{t("scripts.review.decline")}
					</Button>
					<Button
						variant="danger"
						disabled={!picked}
						onClick={() => onAnswer(picked)}
					>
						<RiPlayLine />
						{t("programs.review.run")}
					</Button>
				</div>
			</div>
		</>
	);
};

export default ProgramReview;
