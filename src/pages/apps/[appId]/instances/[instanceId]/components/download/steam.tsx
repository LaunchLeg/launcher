import { RiFileCopy2Line } from "@remixicon/react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { SettingRow, settingsCard } from "#components/ui/settings.js";
import { bytesToSize, type DiskSpace } from "#lib/core/utils.js";
import type { SteamGame, SteamVersion } from "#lib/instance/steamCopy.js";

/**
 * Offers the copy of the game Steam has installed in place of a download.
 * It goes to the folder picked in the dialog, then is checked like any other.
 */
const SteamCopy = ({
	game,
	version,
	diskSpace,
	disabled,
	onCopy,
}: {
	game: SteamGame;
	// Whether it is the version picked; undefined when it can't be told
	version: SteamVersion | undefined;
	diskSpace: DiskSpace | null | undefined;
	disabled: boolean;
	onCopy: () => void;
}) => {
	const t = useTranslations();
	const short = !!diskSpace && diskSpace.availableBytes < game.size;
	return (
		<div className={settingsCard}>
			<SettingRow
				label={t("steam_copy.found")}
				hint={
					<>
						{t("steam_copy.hint")}{" "}
						{version === "same" && `${t("steam_copy.same_version")} `}
						{version === "other" && (
							<span className="text-warning">
								{t("steam_copy.other_version")}{" "}
							</span>
						)}
						<span
							className={`tabular-nums ${short ? "text-danger-fg" : "text-fg-muted"}`}
						>
							{t("steam_copy.space", {
								needed: bytesToSize(game.size),
								free: diskSpace ? bytesToSize(diskSpace.availableBytes) : "-",
							})}
						</span>
					</>
				}
			>
				<Button
					size="sm"
					title={game.dir}
					disabled={disabled || !diskSpace || short}
					onClick={onCopy}
				>
					<RiFileCopy2Line />
					{t("steam_copy.button")}
				</Button>
			</SettingRow>
		</div>
	);
};

export default SteamCopy;
