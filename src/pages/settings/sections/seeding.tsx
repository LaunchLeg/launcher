import { RiStopCircleLine, RiUploadCloud2Line } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import Button from "#components/ui/button.js";
import { SettingsSection, settingsRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { bytesToSize } from "#lib/core/utils.js";
import {
	listSeeding,
	type SeedInfo,
	stopSeeding,
} from "#lib/download/seeding.js";
import { samePath } from "#lib/instance/move.js";

// How often the list is read while the page is open
const POLL_MS = 3_000;

/**
 * What seeds now (the opt-in setting in Settings → Launcher → Torrents), with
 * a Stop for each. Shown only while something seeds.
 */
const SeedingSection = () => {
	const t = useTranslations();
	const { entries } = useLibrary();
	const { showError } = useErrors();
	const [seeds, setSeeds] = useState<SeedInfo[]>([]);
	const [stopping, setStopping] = useState<string>();

	useEffect(() => {
		let stopped = false;
		const read = () =>
			listSeeding()
				.then((list) => {
					if (!stopped) setSeeds(list);
				})
				.catch(() => {});
		read();
		const timer = window.setInterval(read, POLL_MS);
		return () => {
			stopped = true;
			window.clearInterval(timer);
		};
	}, []);

	if (!seeds.length) return null;

	const handleStop = async (dir: string) => {
		setStopping(dir);
		try {
			await stopSeeding(dir);
			setSeeds((prev) => prev.filter((seed) => seed.dir !== dir));
		} catch (err) {
			await showError(err);
		} finally {
			setStopping(undefined);
		}
	};

	return (
		<SettingsSection
			title={t("settings.downloads.seeding.title")}
			footer={t("settings.downloads.seeding.footer")}
		>
			{seeds.map((seed) => {
				const entry = entries.find((e) => samePath(e.installPath, seed.dir));
				const game = entry
					? [entry.appName, entry.instanceName].filter(Boolean).join(" · ")
					: seed.name;
				const minutes = Math.ceil(seed.secondsLeft / 60);
				return (
					<div
						key={seed.dir}
						className={`${settingsRow} flex flex-row items-center justify-between gap-4`}
					>
						<div className="flex min-w-0 flex-row items-center gap-2.5">
							<RiUploadCloud2Line className="size-4 shrink-0 text-fg-faint" />
							<div className="flex min-w-0 flex-col gap-0.5">
								<span className="truncate text-[13px] text-fg">{game}</span>
								<span className="text-xs text-fg-subtle tabular-nums">
									{t("settings.downloads.seeding.shared", {
										uploaded: bytesToSize(seed.uploaded),
										target: bytesToSize(seed.size * seed.ratio),
										rate: bytesToSize(seed.uploadRate),
										minutes,
									})}
								</span>
							</div>
						</div>
						<Button
							variant="secondary"
							size="sm"
							disabled={stopping === seed.dir}
							onClick={() => handleStop(seed.dir)}
						>
							<RiStopCircleLine className="size-4" />
							{t("settings.downloads.seeding.stop")}
						</Button>
					</div>
				);
			})}
		</SettingsSection>
	);
};

export default SeedingSection;
