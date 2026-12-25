import { useTranslations } from "use-intl";
import type { ScriptTask } from "#schema/registry.js";

interface ScriptTextProps {
	script: ScriptTask;
	content: string;
	/** The registry it comes from, when the user is asked about it. */
	registryName?: string;
}

/** A script a registry runs, in full, with what runs it and where it is. */
const ScriptText = ({ script, content, registryName }: ScriptTextProps) => {
	const t = useTranslations();
	return (
		<>
			<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px] leading-5">
				{registryName && (
					<>
						<dt className="text-fg-subtle">{t("scripts.review.registry")}</dt>
						<dd className="text-fg">{registryName}</dd>
					</>
				)}
				<dt className="text-fg-subtle">{t("scripts.review.shell")}</dt>
				<dd className="text-fg">{t(`scripts.shell.${script.shell}`)}</dd>
				<dt className="text-fg-subtle">{t("scripts.review.source")}</dt>
				<dd className="min-w-0 break-all text-fg">
					{script.file ? (
						<span className="font-mono text-xs">{script.file}</span>
					) : (
						t("scripts.review.inline")
					)}
				</dd>
				{!!script.args?.length && (
					<>
						<dt className="text-fg-subtle">{t("scripts.review.args")}</dt>
						<dd className="min-w-0 font-mono text-xs leading-5 break-all text-fg">
							{script.args.join(" ")}
						</dd>
					</>
				)}
			</dl>
			<pre
				// biome-ignore lint/a11y/noNoninteractiveTabindex: scrolls by keyboard
				tabIndex={0}
				className="max-h-72 overflow-auto rounded-field border border-line-field bg-well p-3 font-mono text-xs leading-5 whitespace-pre text-fg-soft"
			>
				{content}
			</pre>
		</>
	);
};

export default ScriptText;
