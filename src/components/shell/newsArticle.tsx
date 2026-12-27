import { RiExternalLinkLine } from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReactNode } from "react";
import { useLocale, useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import FormattedText from "#components/ui/formattedText.js";
import { readSimpleText } from "#lib/core/simpleText.js";
import type { NewsItem } from "#schema/registry.js";

/** When a piece of news is from, and the version it is about. */
const useNewsAbout = () => {
	const t = useTranslations();
	const language = useLocale();
	return (item: NewsItem) =>
		[
			new Date(`${item.date}T12:00:00`).toLocaleDateString(language, {
				dateStyle: "medium",
			}),
			item.version && t("version.label", { version: item.version }),
		]
			.filter(Boolean)
			.join(" · ");
};

/** One piece of a game's news, whole. */
const NewsArticle = ({
	item,
	mark,
}: {
	item: NewsItem;
	// Before the title
	mark?: ReactNode;
}) => {
	const t = useTranslations();
	const about = useNewsAbout();
	return (
		<>
			<h3 className="text-sm font-medium text-fg-strong wrap-anywhere">
				{mark}
				{item.title}
			</h3>
			<span className="text-xs text-fg-subtle tabular-nums">{about(item)}</span>
			{item.text && <FormattedText blocks={readSimpleText(item.text)} />}
			{item.url && (
				<Button
					variant="ghost"
					size="sm"
					className="-ms-3"
					title={item.url}
					onClick={() => openUrl(item.url ?? "")}
				>
					<RiExternalLinkLine />
					{t("news.more")}
				</Button>
			)}
		</>
	);
};

export { NewsArticle, useNewsAbout };
