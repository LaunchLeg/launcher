import type { AppDetails, NewsItem } from "#schema/registry.js";

/** The game's news, the newest first. Those of one day keep their order. */
const sortedNews = (app: Pick<AppDetails, "news">): NewsItem[] =>
	[...(app.news ?? [])].sort((a, b) => b.date.localeCompare(a.date));

/** What the newest news is remembered by once seen; undefined without any. */
const newestNews = (app: Pick<AppDetails, "news">): string | undefined => {
	const [newest] = sortedNews(app);
	return newest && `${newest.date} ${newest.title}`;
};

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

export { listedChanges, newestNews, sortedNews };
