import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useLibrary } from "#components/providers/library.js";
import { gameHref } from "#components/shell/games.js";
import { NewsArticle } from "#components/shell/newsArticle.js";
import AppLogo from "#components/ui/logo.js";
import type { LibraryGame } from "#lib/library/catalog.js";
import { type FeedItem, newestNews } from "#lib/library/news.js";

const keyOf = ({ app, item }: FeedItem) =>
	`${app.id} ${item.date} ${item.title}`;

/** The news of every game in the library, the newest first. */
const LibraryNews = ({
	feed,
	games,
}: {
	feed: FeedItem[];
	games: LibraryGame[];
}) => {
	const t = useTranslations();
	const { updateAppSettings } = useLibrary();
	// Showing it is seeing it; the marks stay until the tab is left
	const [marked] = useState(
		() => new Set(feed.filter(({ unseen }) => unseen).map(keyOf)),
	);
	useEffect(() => {
		const apps = new Set(
			feed.filter(({ unseen }) => unseen).map(({ app }) => app),
		);
		for (const app of apps)
			updateAppSettings(app.id, { newsSeen: newestNews(app) }).catch((err) =>
				console.warn("The news could not be marked as seen:", err),
			);
	}, [feed, updateAppSettings]);

	return (
		<ul className="flex max-w-3xl flex-col divide-y divide-line-soft pt-2 pr-10 pb-16 pl-6">
			{feed.map((entry) => {
				const { app, item } = entry;
				return (
					<li key={keyOf(entry)} className="flex flex-row gap-3.5 py-4">
						<AppLogo
							src={app.assets.logo}
							cover={app.assets.card}
							name={app.name}
							className="size-9 shrink-0"
						/>
						<article className="flex min-w-0 grow flex-col items-start gap-1">
							<Link
								to={gameHref(
									app,
									games.find((game) => game.app.id === app.id),
								)}
								className="max-w-full truncate rounded-chip text-xs text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
							>
								{app.name}
							</Link>
							<NewsArticle
								item={item}
								mark={
									marked.has(keyOf(entry)) && (
										<span
											role="img"
											aria-label={t("news.new")}
											className="me-2 inline-block size-1.5 rounded-dot bg-highlight align-middle"
										/>
									)
								}
							/>
						</article>
					</li>
				);
			})}
		</ul>
	);
};

export default LibraryNews;
