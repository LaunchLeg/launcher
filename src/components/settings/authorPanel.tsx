import { useId } from "react";
import { useTranslations } from "use-intl";
import { setAuthorMode, useAuthor } from "#components/providers/author.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";

// A large registry can have thousands, too many to show at once
const MAX_LISTED = 200;

/**
 * A registry file's author mode: its switch, and what the check of the file
 * found. The findings are in English, as `yarn registry-validate` prints them.
 */
const AuthorPanel = ({ registryId }: { registryId: string }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const id = useId();
	const { on, reports } = useAuthor();
	const active = on.includes(registryId);
	const report = reports[registryId];
	const findings = [
		...(report?.errors ?? []).map((finding) => ({ ...finding, error: true })),
		...(report?.warnings ?? []).map((finding) => ({
			...finding,
			error: false,
		})),
	];
	return (
		<div className="flex flex-col gap-2 pt-1">
			<div className="flex flex-row items-center gap-2.5">
				<Switch
					id={id}
					checked={active}
					onCheckedChange={(next) => {
						setAuthorMode(registryId, next).catch((err) => showError(err));
					}}
				/>
				<label htmlFor={id} className="text-xs leading-4.5 text-fg-muted">
					{t("author.label")}
					<span className="text-fg-subtle"> · {t("author.hint")}</span>
				</label>
			</div>
			{active && report && (
				<div className="flex flex-col gap-1.5 rounded-inset border border-line bg-tint-faint px-3 py-2">
					<span
						role="status"
						className={`text-xs leading-4.5 ${report.errors.length ? "text-danger-fg" : report.warnings.length ? "text-warning" : "text-fg-muted"}`}
					>
						{t("author.found", {
							errors: report.errors.length,
							warnings: report.warnings.length,
						})}
					</span>
					{findings.length > 0 && (
						<ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto text-xs leading-4.5 wrap-anywhere select-text">
							{findings
								.slice(0, MAX_LISTED)
								.map(({ line, path, message, error }) => (
									<li
										key={`${line} ${path} ${message}`}
										className="flex flex-col"
									>
										<span className={error ? "text-danger-fg" : "text-fg"}>
											{message}
										</span>
										<span className="font-mono text-[11px] text-fg-subtle">
											{t("author.line", { line: String(line) })}
											{path && ` · ${path}`}
										</span>
									</li>
								))}
							{findings.length > MAX_LISTED && (
								<li className="text-fg-subtle">
									{t("author.first", { count: MAX_LISTED })}
								</li>
							)}
						</ul>
					)}
				</div>
			)}
		</div>
	);
};

export default AuthorPanel;
