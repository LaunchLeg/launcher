import { translate } from "#lib/core/i18n.js";
import { bytesToSize } from "#lib/core/utils.js";
import type { DownloadItem } from "#schema/download.js";

const sizeText = bytesToSize;
const rateText = (bytes: number) =>
	translate("version.download.speed", { speed: bytesToSize(bytes) });

const remainingOf = (item: DownloadItem) =>
	Math.max(0, item.total.size - item.progress.size);

export { rateText, remainingOf, sizeText };
