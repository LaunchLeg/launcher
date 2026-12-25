import { useTranslations } from "use-intl";
import type { RegistryDetails } from "#schema/registry.js";

/**
 * How many games and tools a registry holds. A kind it has none of is left
 * out; an empty registry says it has no games.
 */
const RegistryCount = ({
	registry,
}: {
	registry: Pick<RegistryDetails, "apps" | "tools">;
}) => {
	const t = useTranslations();
	const games = registry.apps.length;
	const tools = registry.tools?.length ?? 0;

	return [
		(games > 0 || tools === 0) &&
			t("settings.launcher.registry.apps", { count: games }),
		tools > 0 && t("settings.launcher.registry.tools", { count: tools }),
	]
		.filter(Boolean)
		.join(", ");
};

export default RegistryCount;
