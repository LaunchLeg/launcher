import { useTranslations } from "use-intl";
import type { RegistryDetails } from "#schema/registry.js";

/**
 * The games and tools of a registry that were left out for a mistake in them,
 * and those shown as they were before it. Pointing at them says what is wrong.
 */
const SkippedEntries = ({
	registry: { skipped = [] },
}: {
	registry: Pick<RegistryDetails, "skipped">;
}) => {
	const t = useTranslations();
	const line = (
		key: "skipped" | "skipped_kept",
		entries: NonNullable<RegistryDetails["skipped"]>,
	) =>
		entries.length > 0 && (
			<span
				className="line-clamp-2 text-xs leading-4.5 text-warning"
				title={entries.map(({ detail }) => detail).join("\n")}
			>
				{t(`settings.launcher.registry.${key}`, {
					games: entries
						.map(({ name, id, index }) => name ?? id ?? `#${index + 1}`)
						.join(", "),
				})}
			</span>
		);
	return (
		<>
			{line(
				"skipped",
				skipped.filter(({ kept }) => !kept),
			)}
			{line(
				"skipped_kept",
				skipped.filter(({ kept }) => kept),
			)}
		</>
	);
};

export default SkippedEntries;
