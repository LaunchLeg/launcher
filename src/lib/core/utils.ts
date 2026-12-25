import { invokeCommand } from "#lib/core/errors.js";
import { formatNumber, getTranslations } from "#lib/core/i18n.js";

const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"];
const RUSSIAN_UNITS = ["Б", "КБ", "МБ", "ГБ", "ТБ"];
/** The labels of sizes, from bytes up, in the language in use. */
const sizeUnits = () =>
	getTranslations().language === "ru" ? RUSSIAN_UNITS : SIZE_UNITS;

/**
 * A size as people read it: "512 B", "1.50 GB", with the numbers and labels
 * of the language in use. Powers of 1024 with the
 * labels file managers use. Anything under a byte, or not a number, reads
 * "0 B".
 */
const bytesToSize = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes < 1) return `0 ${sizeUnits()[0]}`;
	const unit = Math.min(
		Math.floor(Math.log(bytes) / Math.log(1024)),
		SIZE_UNITS.length - 1,
	);
	const digits = unit === 0 ? 0 : 2;
	const value = formatNumber(bytes / 1024 ** unit, {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
		useGrouping: false,
	});
	return `${value} ${sizeUnits()[unit]}`;
};

export interface DiskSpace {
	totalBytes: number;
	availableBytes: number;
	usedBytes: number;
}

const checkDiskSpace = async (path: string): Promise<DiskSpace> => {
	return await invokeCommand<DiskSpace>("check_disk_space", { path });
};

/** Runs `task` on every item, at most `limit` at a time. */
const eachLimited = async <T>(
	items: Iterable<T>,
	limit: number,
	task: (item: T) => Promise<void>,
): Promise<void> => {
	// The workers take turns from one iterator
	const queue = [...items].values();
	await Promise.all(
		Array.from({ length: limit }, async () => {
			for (const item of queue) await task(item);
		}),
	);
};

/** How much is done: "42.5%", with the numbers of the language in use. */
const percentText = (percent: number): string =>
	`${formatNumber(percent, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;

export { bytesToSize, checkDiskSpace, eachLimited, percentText, sizeUnits };
