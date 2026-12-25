import { invokeCommand } from "#lib/core/errors.js";
import type { PageDownloadConfig } from "#schema/registry.js";

/*
 * What file hosts say about the file behind a download page: its name and
 * size (providers::page::hosts). Some answer from their APIs, others from
 * their pages, most with the size rounded. The page of a host it does not
 * know gives only a size it shows, an estimate, and no name. FileDitch's
 * addresses end in the name, so it is never asked for it.
 *
 * Asked only about what is being installed, never for a whole registry: one
 * lists thousands of pages, and a host asked about all of them turns the
 * launcher away. The answers are kept until the launcher closes.
 */

interface PageFile {
	// Only known hosts name it
	name?: string;
	size?: number | null;
	// The size is rounded, as the host's page shows it
	estimated?: boolean;
}

// What the hosts said, by page address
const answers = new Map<string, PageFile>();
// The pages being asked about now
const asking = new Map<string, Promise<void>>();
// The pages asked about before, answered or not
const asked = new Set<string>();

/** Forgets what the hosts said, so they are asked again. */
const forgetPages = () => {
	answers.clear();
	asked.clear();
};

/**
 * Asks the hosts about the pages with no answer yet, and waits for the ones
 * being asked about already. With `once`, a page that got no answer before is
 * not asked about again.
 */
const askPages = async (
	urls: string[],
	once = false,
	referer?: string,
): Promise<void> => {
	const wanted = [...new Set(urls)].filter(
		(url) => !answers.has(url) && !asking.has(url) && !(once && asked.has(url)),
	);
	if (wanted.length) {
		// A host may show its pages only to visitors from a given site
		const run = invokeCommand<(PageFile | null)[]>("page_files", {
			urls: wanted,
			referer,
		})
			.then((files) => {
				wanted.forEach((url, index) => {
					const file = files[index];
					if (file) answers.set(url, file);
				});
			})
			.catch((err) => console.warn("Looking up download pages failed:", err))
			.finally(() => {
				for (const url of wanted) asking.delete(url);
			});
		for (const url of wanted) {
			asking.set(url, run);
			asked.add(url);
		}
	}
	await Promise.all(urls.map((url) => asking.get(url)));
};

/**
 * What the host says about a page download's file. An archive in parts takes
 * all their sizes, when the host gives each one's; the parts are only asked
 * about once the first has one, as most hosts give all or none.
 */
const pageFile = async (
	dl: PageDownloadConfig,
): Promise<PageFile | undefined> => {
	await askPages([dl.url], false, dl.referer);
	const first = answers.get(dl.url);
	if (!dl.parts || first?.size == null) return first;
	await askPages(dl.parts, false, dl.referer);
	let size = first.size;
	let estimated = first.estimated;
	for (const url of dl.parts) {
		const part = answers.get(url);
		if (part?.size == null) return { name: first.name };
		size += part.size;
		estimated ||= part.estimated;
	}
	return { name: first.name, size, estimated };
};

const FILEDITCH_HOSTS = ["itsfileditchfiles.st"];

/**
 * The file's name when the page's address says it, which only FileDitch's
 * do: `<host>/<server>/<id>/<name>`. The file itself then comes from another
 * address, which ends in a long token instead.
 */
const nameInAddress = (url: string): string | undefined => {
	const { hostname, pathname } = new URL(url);
	if (!FILEDITCH_HOSTS.includes(hostname.replace(/^www\./, ""))) return;
	const segments = pathname.split("/").filter(Boolean);
	if (segments.length !== 3) return;
	try {
		const name = decodeURIComponent(segments[2]);
		// Saved under it: only a plain file name, never a path, as the backend
		// takes them (is_plain_name in files::confine)
		const plain =
			!/[\\/:]/.test(name) &&
			!name.includes("\0") &&
			!/^[ .]*$/.test(name) &&
			name === name.trim();
		return plain ? name : undefined;
	} catch {
		return;
	}
};

/**
 * The name a page download's file is saved as, when it is known yet: the
 * one its path gives it, else the page's address's or the host's
 */
const pageFileName = (dl: PageDownloadConfig): string | undefined =>
	(!dl.extract && dl.path && !/[\\/]$/.test(dl.path)
		? dl.path.split(/[\\/]/).pop()
		: undefined) ??
	nameInAddress(dl.url) ??
	answers.get(dl.url)?.name;

/**
 * Whether only the host can say where a page download's file goes: its name
 * is not known yet, and the file, or the archive that stays, is saved under
 * it.
 */
const needsPageName = (dl: PageDownloadConfig): boolean =>
	pageFileName(dl) === undefined &&
	(dl.extract ? !!dl.extract.keepArchive : !dl.path || /[\\/]$/.test(dl.path));

/** Asks the host for the name of a page download's file, when it is needed. */
const findPageName = async (dl: PageDownloadConfig): Promise<void> => {
	if (needsPageName(dl)) await askPages([dl.url], true, dl.referer);
};

/**
 * The size the host says the file behind one download page has, which tells
 * it from the files the page's ads start.
 */
const pageFileSize = async (
	url: string,
	referer?: string,
): Promise<number | undefined> => {
	await askPages([url], true, referer);
	return answers.get(url)?.size ?? undefined;
};

export {
	findPageName,
	forgetPages,
	nameInAddress,
	needsPageName,
	pageFile,
	pageFileName,
	pageFileSize,
};
