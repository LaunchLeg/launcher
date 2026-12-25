import { RiPuzzle2Line } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import Card, {
	CardFigure,
	type CardSize,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";

/** Mods by name, as many as a card has room for. */
const ModNames = ({ names, height }: { names: string[]; height: number }) => (
	// Cut after the last whole row there is room for: two, or seven
	<ul
		className={`flex flex-row flex-wrap content-start gap-1 overflow-hidden ${height > 1 ? "max-h-41" : "max-h-11"}`}
	>
		{names.map((name, index) => (
			<li
				// Two mods can have one name
				// biome-ignore lint/suspicious/noArrayIndexKey: see above
				key={index}
				className="max-w-full truncate rounded-tag border border-line-overlay px-2 text-xs leading-4.5 text-fg-muted"
			>
				{name}
			</li>
		))}
	</ul>
);

/** The mods that are on; opens their settings. */
const ModsCard = ({
	enabled,
	height,
}: Pick<CardSize, "height"> & { enabled: string[] }) => {
	const t = useTranslations();
	const [, setLocation] = useLocation();
	return (
		<Card
			icon={RiPuzzle2Line}
			title={t("cards.names.mods")}
			label={t("cards.manage_mods")}
			onOpen={() => setLocation("/settings/mods")}
		>
			<CardFigure>{t("cards.mods_on", { count: enabled.length })}</CardFigure>
			<ModNames names={enabled} height={height} />
		</Card>
	);
};

export { ModNames };
export default ModsCard;
