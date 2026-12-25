import type { Translate } from "#lib/core/i18n.js";
import type { DownloadItem } from "#schema/download.js";

/** What the user has to do in the window a download waits on. */
const waitingText = (
	t: Translate,
	{ host, step, part }: NonNullable<DownloadItem["waitingOn"]>,
): string => {
	if (step === "verify") return t("version.download.challenge", { host });
	return part
		? t("version.download.page_part", {
				host,
				part: part.index,
				parts: part.count,
			})
		: t("version.download.page", { host });
};

export { waitingText };
