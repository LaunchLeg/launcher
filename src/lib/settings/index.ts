import BRAND from "#lib/core/brand.js";
import type { MessageKey } from "#lib/core/i18n.js";

/*
 * The launcher's settings by their translation keys, for the command palette
 * to find without opening their page (src/test/palette.test.tsx compares
 * them with the pages). The page itself is searched as it is shown (see
 * pages/settings/search).
 */

interface Setting {
	label: MessageKey;
	// The section it is in
	group?: MessageKey;
	page: "launcher" | "downloads";
	// Shown only with it: a registry that downloads so, on that system, or by a
	// brand that has it
	needs?:
		| "steam"
		| "torrent"
		| "linux"
		| "discord"
		| "error_reports"
		| "updater"
		| "nightly"
		| "fullscreen";
}

const SETTINGS: Setting[] = [
	{
		label: "settings.global.language.label",
		group: "settings.sections.display",
		page: "launcher",
	},
	{
		label: "settings.launcher.interface_size.label",
		group: "settings.sections.display",
		page: "launcher",
	},
	{
		label: "settings.launcher.controller.label",
		group: "settings.sections.display",
		page: "launcher",
	},
	...(BRAND.customTheme
		? [
				{
					label: "settings.launcher.theme.label",
					group: "settings.sections.display",
					page: "launcher",
				} as const,
			]
		: []),
	...(
		[
			"fullscreen.settings.covers.label",
			"fullscreen.settings.sort",
			"fullscreen.settings.buttons.label",
			"fullscreen.settings.start.label",
		] as const
	).map(
		(label): Setting => ({
			label,
			group: "fullscreen.settings.group",
			page: "launcher",
			needs: "fullscreen",
		}),
	),
	{
		label: "settings.launcher.background.label",
		group: "settings.sections.background",
		page: "launcher",
	},
	{
		label: "settings.launcher.autostart.label",
		group: "settings.sections.background",
		page: "launcher",
	},
	{
		label: "settings.launcher.autostart.hidden.label",
		group: "settings.sections.background",
		page: "launcher",
	},
	{
		label: "settings.launcher.notifications.label",
		group: "settings.sections.background",
		page: "launcher",
	},
	{
		label: "settings.launcher.discord_activity.label",
		group: "settings.sections.background",
		page: "launcher",
		needs: "discord",
	},
	{
		label: "settings.launcher.game_start.label",
		group: "settings.sections.background",
		page: "launcher",
	},
	...(BRAND.cloud
		? [
				{
					label: "cloud.server.label",
					group: "cloud.title",
					page: "launcher",
				} as const,
			]
		: []),
	{
		label: "settings.global.install_path.label",
		group: "settings.sections.install",
		page: "launcher",
	},
	{
		label: "move.games.label",
		group: "settings.sections.install",
		page: "launcher",
	},
	{
		label: "settings.storage.title",
		group: "settings.sections.install",
		page: "launcher",
	},
	{
		label: "saves.backups_folder.label",
		group: "saves.title",
		page: "launcher",
	},
	{
		label: "settings.launcher.steam_speed.label",
		page: "launcher",
		needs: "steam",
	},
	{
		label: "settings.launcher.torrent.upload.label",
		group: "settings.sections.torrents",
		page: "launcher",
		needs: "torrent",
	},
	{
		label: "settings.launcher.torrent.dht.label",
		group: "settings.sections.torrents",
		page: "launcher",
		needs: "torrent",
	},
	{
		label: "settings.launcher.torrent.port.label",
		group: "settings.sections.torrents",
		page: "launcher",
		needs: "torrent",
	},
	{
		label: "settings.launcher.torrent.upnp.label",
		group: "settings.sections.torrents",
		page: "launcher",
		needs: "torrent",
	},
	{
		label: "settings.launcher.seed.label",
		group: "settings.sections.torrents",
		page: "launcher",
		needs: "torrent",
	},
	{
		label: "compat.proton.default_label",
		group: "compat.section.header",
		page: "launcher",
		needs: "linux",
	},
	{
		label: "compat.umu.label",
		group: "compat.section.header",
		page: "launcher",
		needs: "linux",
	},
	{
		label: "settings.launcher.registry_refresh.label",
		group: "settings.launcher.registry.header",
		page: "launcher",
	},
	{
		label: "settings.launcher.data.label",
		group: "settings.sections.data",
		page: "launcher",
	},
	{
		label: "settings.launcher.logs.label",
		group: "settings.sections.logs",
		page: "launcher",
	},
	{
		label: "settings.launcher.report.label",
		group: "settings.sections.logs",
		page: "launcher",
	},
	{
		label: "settings.launcher.error_reports.label",
		group: "settings.sections.privacy",
		page: "launcher",
		needs: "error_reports",
	},
	{
		label: "settings.launcher.check_updates.label",
		group: "settings.launcher.about.header",
		page: "launcher",
		needs: "updater",
	},
	{
		label: "settings.launcher.update_channel.label",
		group: "settings.launcher.about.header",
		page: "launcher",
		needs: "nightly",
	},
	{
		label: "settings.downloads.when.continue.label",
		group: "settings.downloads.when.title",
		page: "launcher",
	},
	{
		label: "settings.downloads.when.updates.label",
		group: "settings.downloads.when.title",
		page: "launcher",
	},
	{
		label: "settings.downloads.when.hours.label",
		group: "settings.downloads.when.title",
		page: "launcher",
	},
	{
		label: "settings.downloads.when.playing.label",
		group: "settings.downloads.when.title",
		page: "launcher",
	},
	{
		label: "settings.downloads.when.awake.label",
		group: "settings.downloads.when.title",
		page: "launcher",
	},
	{
		label: "settings.downloads.when.done.label",
		group: "settings.downloads.after.title",
		page: "downloads",
	},
];

export type { Setting };
export { SETTINGS };
