import type { DownloadConfig } from "#schema/registry.js";

/**
 * Where a download comes from: its source, and the server for one with an
 * address. When one loses its connection, the others from there would most
 * likely fail the same way; those from elsewhere need not wait for it.
 */
const originOf = (download: DownloadConfig): string => {
	switch (download.source) {
		case "https":
		case "page":
		case "request":
			return URL.canParse(download.url)
				? new URL(download.url).host
				: download.source;
		// Its peers are its own
		case "torrent":
			return `torrent ${download.url}`;
		case "release":
			return download.host ?? download.provider ?? "github";
		case "actions":
			return "github";
		case "steam":
			return "steam";
	}
};

export { originOf };
