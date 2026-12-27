import type { AppDetails, NewsItem } from "#schema/registry.js";

/** The game's news, the newest first. Those of one day keep their order. */
const sortedNews = (app: Pick<AppDetails, "news">): NewsItem[] =>
	[...(app.news ?? [])].sort((a, b) => b.date.localeCompare(a.date));

/** What the newest news is remembered by once seen; undefined without any. */
const newestNews = (app: Pick<AppDetails, "news">): string | undefined => {
	const [newest] = sortedNews(app);
	return newest && `${newest.date} ${newest.title}`;
};

/** The news newer than what was seen; of a game never looked at, the newest. */
const unseenNews = (
	app: Pick<AppDetails, "news">,
	seen: string | undefined,
): NewsItem[] => {
	const news = sortedNews(app);
	if (seen === undefined) return news.slice(0, 1);
	const at = news.findIndex((item) => `${item.date} ${item.title}` === seen);
	// One no longer listed: by its date
	return at < 0
		? news.filter((item) => item.date > seen.slice(0, 10))
		: news.slice(0, at);
};

interface FeedItem {
	app: AppDetails;
	item: NewsItem;
	unseen: boolean;
}

// The newest of the whole library: older ones are on each game's page
const FEED_LENGTH = 100;

/** The news of several games as one list, the newest first. */
const newsFeed = (
	apps: readonly AppDetails[],
	seenOf: (appId: string) => string | undefined,
): FeedItem[] =>
	apps
		.flatMap((app) => {
			const unseen = new Set(unseenNews(app, seenOf(app.id)));
			return sortedNews(app).map((item) => ({
				app,
				item,
				unseen: unseen.has(item),
			}));
		})
		.sort((a, b) => b.item.date.localeCompare(a.item.date))
		.slice(0, FEED_LENGTH);

// More than this is history, not what an update brings
const MOST_CHANGES = 3;

/**
 * The lists of changes to show before updating a version, the newest first:
 * its own, or when the news names other versions, all of them.
 */
const listedChanges = (
	app: Pick<AppDetails, "news">,
	version: string,
): NewsItem[] => {
	const changes = sortedNews(app).filter((item) => item.version);
	const own = changes.filter((item) => item.version === version);
	return (own.length ? own : changes).slice(0, MOST_CHANGES);
};

export type { FeedItem };
export { listedChanges, newestNews, newsFeed, sortedNews, unseenNews };
