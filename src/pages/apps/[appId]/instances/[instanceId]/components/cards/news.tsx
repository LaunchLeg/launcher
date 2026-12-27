import { RiNewspaperLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { useAppSettings } from "#components/providers/library.js";
import { NewsArticle, useNewsAbout } from "#components/shell/newsArticle.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import { newestNews, sortedNews } from "#lib/library/news.js";
import Card, {
	type CardSize,
	CardText,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";
import type { AppDetails } from "#schema/registry.js";

const NEWS_DIALOG = "news-dialog";

/** The newest news, marked while there is some the player hasn't seen. */
const NewsCard = ({
	app,
	width,
	height,
}: CardSize & {
	app: AppDetails;
}) => {
	const t = useTranslations();
	const about = useNewsAbout();
	const { settings, loading, update } = useAppSettings(app.id);
	const newest = newestNews(app);
	const unseen = !loading && settings.newsSeen !== newest;
	const news = sortedNews(app);
	const [first, ...others] = news;
	if (!first) return null;

	return (
		<>
			<Card
				icon={RiNewspaperLine}
				title={t("news.title")}
				label={unseen ? t("news.unseen") : t("news.title")}
				mark={
					unseen && (
						<span
							aria-hidden="true"
							className="size-1.5 shrink-0 rounded-dot bg-highlight"
						/>
					)
				}
				onOpen={() => {
					openDialog(NEWS_DIALOG);
					if (unseen)
						update({ newsSeen: newest }).catch((err) =>
							console.warn("The news could not be marked as seen:", err),
						);
				}}
			>
				<CardText value={first.title} detail={about(first)} />
				{first.text && (height > 1 || width > 2) && (
					<p
						className={`text-[13px] leading-5 text-fg-muted wrap-anywhere ${height > 1 ? "mt-1 line-clamp-4" : "line-clamp-1"}`}
					>
						{first.text}
					</p>
				)}
				{height > 1 && others[0] && (
					<div className="mt-auto flex min-w-0 shrink-0 flex-col gap-0.5 border-t border-line-soft pt-2">
						<CardText value={others[0].title} detail={about(others[0])} />
					</div>
				)}
			</Card>
			<Dialog id={NEWS_DIALOG} width="lg" title={t("news.title")}>
				<ul className="flex flex-col divide-y divide-line-soft">
					{news.map((item) => (
						<li
							key={`${item.date} ${item.title}`}
							className="flex flex-col items-start gap-1 py-3 first:pt-0 last:pb-0"
						>
							<NewsArticle item={item} />
						</li>
					))}
				</ul>
			</Dialog>
		</>
	);
};

export default NewsCard;
