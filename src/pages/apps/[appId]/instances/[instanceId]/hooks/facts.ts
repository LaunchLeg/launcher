import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { openPlayHistory } from "#components/dialogs/playHistory.js";
import { useLibrary } from "#components/providers/library.js";
import { usePlayTime, useTimeAgo } from "#components/shell/games.js";
import { invokeCommand } from "#lib/core/errors.js";
import { bytesToSize } from "#lib/core/utils.js";
import { instancePlayed } from "#lib/library/playtime.js";

/** A labelled figure under the game's name. */
interface Fact {
	label: string;
	value: string;
	title?: string;
	// Opens more about it
	onOpen?: () => void;
	// The Activity card says it too: only for themes without the cards
	inCards?: boolean;
	// It is the version, which can be picked before it is installed
	version?: boolean;
}

interface FactsOptions {
	appId: string;
	instanceId: string;
	version: string | undefined;
	developer: string | undefined;
	// The day it came out, as YYYY-MM-DD
	releasedAt: string | undefined;
	running: boolean;
	// Where a download that stopped left its files
	unfinishedDir: string | undefined;
}

/** The figures shown under the name of an instance. */
const useFacts = ({
	appId,
	instanceId,
	version,
	developer,
	releasedAt,
	running,
	unfinishedDir,
}: FactsOptions): Fact[] => {
	const t = useTranslations();
	const library = useLibrary();
	const timeAgo = useTimeAgo();
	const language = useLocale();
	const playTime = usePlayTime();
	// Version, play time and when it was last played, of this version, as
	// labelled figures under the name
	const playRecord = instancePlayed(library.appSettings[appId], instanceId);
	const playedFor = playTime(playRecord?.seconds);
	const lastPlayed = Date.parse(playRecord?.lastAt ?? "");
	const facts: Fact[] = [
		...(version
			? [
					{
						label: t("version.facts.version"),
						value: version,
						version: true,
					},
				]
			: []),
		...(playedFor
			? [
					{
						label: t("version.facts.play_time"),
						value: playedFor,
						title: t("library.launches", { count: playRecord?.launches ?? 0 }),
						onOpen: openPlayHistory,
						inCards: true,
					},
				]
			: []),
		...(!Number.isNaN(lastPlayed) && !running
			? [
					{
						label: t("version.facts.last_played"),
						value: timeAgo(lastPlayed),
						inCards: true,
					},
				]
			: []),
		...(developer
			? [
					{
						label: t("version.facts.developer"),
						value: developer,
						title: developer,
					},
				]
			: []),
		...(releasedAt
			? [
					{
						label: t("version.facts.released"),
						value: new Date(`${releasedAt}T12:00:00`).toLocaleDateString(
							language,
							{ dateStyle: "medium" },
						),
					},
				]
			: []),
	];

	const [partSize, setPartSize] = useState(0);
	useEffect(() => {
		setPartSize(0);
		if (!unfinishedDir) return;
		let live = true;
		invokeCommand<(number | null)[]>("folder_sizes", { dirs: [unfinishedDir] })
			.then(([size]) => {
				if (live) setPartSize(size ?? 0);
			})
			.catch((err) => console.warn("Measuring the download failed:", err));
		return () => {
			live = false;
		};
	}, [unfinishedDir]);
	if (partSize > 0)
		facts.push({
			label: t("version.facts.downloaded"),
			value: bytesToSize(partSize),
		});

	return facts;
};

export type { Fact };
export default useFacts;
