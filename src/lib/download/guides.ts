/*
 * Guides explain a way of getting games to someone new to it: what happens,
 * what it means for them and what it risks (see components/providers/guide).
 */

/** A guide a download shows by itself, before the first of its kind starts. */
type DownloadGuide = "torrent" | "page";

/** A guide shown by itself once: a download's, or the first Steam sign-in's. */
type FirstGuide = DownloadGuide | "steam";

/** Every guide; the others open only from a button. */
type Guide = FirstGuide | "registry";

/**
 * Shows a guide the user has not been through yet and waits for them to go
 * on; returns at once for one they know. Fails as cancelled when they would
 * rather not download that way.
 */
type ShowGuide = (guide: DownloadGuide, signal?: AbortSignal) => Promise<void>;

export type { DownloadGuide, FirstGuide, Guide, ShowGuide };
