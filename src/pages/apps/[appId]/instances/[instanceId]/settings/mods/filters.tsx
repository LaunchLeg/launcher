import { RiSearchLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { TextInput } from "#components/ui/field.js";
import BRAND from "#lib/core/brand.js";

type Filter = "all" | "on" | "registry" | "yours";

// Without custom mods (BRAND_CUSTOM_MODS) every mod is the registry's, so
// "From the registry" would be the same as "All"
const filters: Filter[] = BRAND.customMods
	? ["all", "on", "registry", "yours"]
	: ["all", "on"];

interface ModFiltersProps {
	query: string;
	onQuery: (query: string) => void;
	filter: Filter;
	onFilter: (filter: Filter) => void;
	enabled: number;
	total: number;
}

/** The search, how many mods are on, and which ones to show. */
const ModFilters = ({
	query,
	onQuery,
	filter,
	onFilter,
	enabled,
	total,
}: ModFiltersProps) => {
	const t = useTranslations();
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-row items-center gap-4">
				<TextInput
					icon={<RiSearchLine />}
					placeholder={t("settings.mods.search")}
					aria-label={t("settings.mods.search")}
					value={query}
					onChange={(e) => onQuery(e.target.value)}
				/>
				<span className="shrink-0 text-xs text-fg-faint tabular-nums">
					{t("settings.mods.enabled", { enabled, total })}
				</span>
			</div>
			<fieldset className="flex flex-row flex-wrap gap-1">
				<legend className="sr-only">{t("settings.mods.filter.label")}</legend>
				{filters.map((id) => (
					<button
						key={id}
						type="button"
						aria-pressed={filter === id}
						onClick={() => onFilter(id)}
						className={`h-7 cursor-pointer rounded-button px-2.5 text-xs transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
							filter === id
								? "bg-tint-strong text-fg"
								: "text-fg-subtle hover:bg-tint hover:text-fg"
						}`}
					>
						{t(`settings.mods.filter.${id}`)}
					</button>
				))}
			</fieldset>
		</div>
	);
};

export type { Filter };
export default ModFilters;
