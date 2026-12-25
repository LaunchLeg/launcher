/*
 * A small registry of three games for tests that show whole pages: each is
 * one file over HTTPS, and one of them can come as a torrent or from Steam.
 */

const game = (id: string, name: string, tasks: object[]) => ({
	id,
	name,
	assets: { logo: "/logo.svg", background: "/logo.svg", card: "/logo.svg" },
	launch: { executable: "Game.exe" },
	instances: [{ version: "main", name: "Main", tasks }],
});

const https = (id: string) => ({
	type: "download",
	source: "https",
	url: `https://files.example.com/${id}/Game.exe`,
	path: "Game.exe",
});

const games = {
	id: "games",
	name: "Test games",
	description: "Games for tests",
	apps: [
		game("alpha", "Alpha", [https("alpha")]),
		game("beta", "Beta", [https("beta")]),
		game("gamma", "Gamma", [https("gamma")]),
	],
};

const torrentGames = {
	...games,
	apps: [
		game("alpha", "Alpha", [
			{
				type: "download",
				source: "torrent",
				url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
			},
		]),
	],
};

const folderOf = (appId: string) => `C:\\Games\\${appId}\\main`;

/** The library's file of an installed game, for the `files` of renderApp. */
const installed = (appId: string, settings: object = {}) => ({
	[`C:\\Config\\library\\${appId}\\main.json`]: {
		appId,
		instanceId: "main",
		appName: appId[0]?.toUpperCase() + appId.slice(1),
		instanceName: "Main",
		os: "windows",
		installPath: folderOf(appId),
		status: "installed",
		...settings,
	},
	[`${folderOf(appId)}\\Game.exe`]: "game",
});

export { folderOf, games, installed, torrentGames };
