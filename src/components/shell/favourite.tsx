import { RiStarFill, RiStarLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import useShelf from "#components/shell/shelf.js";

/** The star of a game's page, once the game is in the library. */
const FavouriteButton = ({
	appId,
	className,
}: {
	appId: string;
	className: string;
}) => {
	const t = useTranslations();
	const { isFavourite, canSort, toggleFavourite } = useShelf();
	if (!canSort(appId)) return null;
	const favourite = isFavourite(appId);
	const Icon = favourite ? RiStarFill : RiStarLine;
	return (
		<button
			type="button"
			aria-pressed={favourite}
			aria-label={t("favourites.title")}
			title={favourite ? t("favourites.remove") : t("favourites.add")}
			className={className}
			onClick={() => toggleFavourite(appId)}
		>
			<Icon className={`size-5 ${favourite ? "text-highlight" : ""}`} />
		</button>
	);
};

export default FavouriteButton;
