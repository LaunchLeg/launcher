import { message } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { type LauncherError, toLauncherError } from "#lib/core/errors.js";
import { errorMessage } from "#lib/core/i18n.js";
import { noteError } from "#lib/core/recentErrors.js";
import { checkDiskSpace, type DiskSpace } from "#lib/core/utils.js";

/** The space of the disk a folder is on; null when it can't be read. */
const useDiskSpace = (path?: string) => {
	const [diskSpace, setDiskSpace] = useState<DiskSpace | null>();

	useEffect(() => {
		if (!path) return;
		// Another folder was asked about since: its answer is the one to show
		let stale = false;
		checkDiskSpace(path)
			.catch((err) => {
				console.warn("Reading the free space failed:", err);
				return null;
			})
			.then((space) => {
				if (!stale) setDiskSpace(space);
			});
		return () => {
			stale = true;
		};
	}, [path]);

	return diskSpace;
};

interface ErrorOptions {
	// Translation key for errors that do not carry one of their own
	defaultKey?: string;
	// Values for the placeholders of the message, on top of the error's own
	params?: Record<string, unknown>;
}

/**
 * Translated error reporting. `errorText` turns anything thrown into the
 * message to show the user; `showError` puts that message in the native error
 * dialog and hands back the normalized error. An error whose key has no text
 * shows the key, so it's clear which one is missing.
 */
const useErrors = () => {
	const t = useTranslations();

	const errorText = useCallback(
		(err: unknown, options?: ErrorOptions): string => {
			const { key, params } = toLauncherError(err, options?.defaultKey);
			return errorMessage(t, key, { ...params, ...options?.params });
		},
		[t],
	);

	const showError = useCallback(
		async (err: unknown, options?: ErrorOptions): Promise<LauncherError> => {
			const error = toLauncherError(err, options?.defaultKey);
			noteError(error);
			await message(errorText(error, options), {
				title: t("errors.header"),
				kind: "error",
			});
			return error;
		},
		[errorText, t],
	);

	return { errorText, showError };
};

// How far back the transfer rate looks, and how much of it it needs first
const RATE_WINDOW_MS = 8000;
const RATE_MIN_MS = 2000;

/**
 * Bytes per second transferred, over the last few seconds. Sampled once a
 * second rather than on progress events, so a download that stalls loses its
 * rate instead of keeping the last one. Starts over whenever `key` changes or
 * the count goes down; `undefined` until there is enough to go on.
 */
const useTransferRate = (key: string | undefined, bytes: number) => {
	const bytesRef = useRef(bytes);
	bytesRef.current = bytes;
	const [rate, setRate] = useState<number | undefined>(undefined);

	useEffect(() => {
		setRate(undefined);
		if (!key) return;
		const samples: { time: number; bytes: number }[] = [];
		const sample = () => {
			const time = performance.now();
			const current = bytesRef.current;
			const last = samples[samples.length - 1];
			if (last && current < last.bytes) samples.length = 0;
			samples.push({ time, bytes: current });
			while (samples.length > 2 && time - samples[0].time > RATE_WINDOW_MS)
				samples.shift();
			const first = samples[0];
			const span = time - first.time;
			setRate(
				span >= RATE_MIN_MS
					? ((current - first.bytes) * 1000) / span
					: undefined,
			);
		};
		sample();
		const timer = setInterval(sample, 1000);
		return () => clearInterval(timer);
	}, [key]);

	return rate;
};

export { useDiskSpace, useErrors, useTransferRate };
