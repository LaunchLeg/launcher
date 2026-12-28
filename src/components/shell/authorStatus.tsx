import { RiFileCodeLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useAuthor } from "#components/providers/author.js";
import { buttonClass } from "#components/ui/button.js";

/**
 * What the last check of the registries in author mode found, on every page:
 * the author sees it next to the game they are writing. Opens the list.
 */
const AuthorStatus = ({ compact = false }: { compact?: boolean }) => {
	const t = useTranslations();
	const { on, reports } = useAuthor();
	const shown = on.flatMap((id) => reports[id] ?? []);
	if (!shown.length) return null;
	const errors = shown.reduce((sum, { errors }) => sum + errors.length, 0);
	const label = t("author.found", {
		errors,
		warnings: shown.reduce((sum, { warnings }) => sum + warnings.length, 0),
	});
	return (
		<Link
			to="~/settings/launcher?tab=registries"
			title={`${t("author.label")}: ${label}`}
			aria-label={compact ? `${t("author.label")}: ${label}` : undefined}
			className={buttonClass(
				"secondary",
				compact ? "icon" : "md",
				compact ? "mx-auto" : "mb-1 w-full",
			)}
		>
			<RiFileCodeLine className={errors ? "text-danger-fg" : ""} />
			{!compact && <span className="truncate">{label}</span>}
		</Link>
	);
};

export default AuthorStatus;
