# Registry examples

Find the case closest to yours, copy it and change the names. The first four are
complete registries, in [`docs/examples`](../examples). The addresses in them are
made up.

**Complete setups**

- [Old versions of a Steam game](#old-versions-of-a-steam-game)
- [A private server](#a-private-server)
- [A modded game](#a-modded-game)
- [Console games with an emulator](#console-games-with-an-emulator)

**Building blocks**

- [Windows and Linux builds](#windows-and-linux-builds)
- [Several places to download from](#several-places-to-download-from)
- [A big archive in parts](#a-big-archive-in-parts)
- [Always the newest GitHub release](#always-the-newest-github-release)
- [An API that knows the newest file](#an-api-that-knows-the-newest-file)
- [A game that comes as an installer](#a-game-that-comes-as-an-installer)
- [A file that must be fresh on every launch](#a-file-that-must-be-fresh-on-every-launch)
- [A game with several clients](#a-game-with-several-clients)
- [Only one version at a time](#only-one-version-at-a-time)
- [Keeping the player's files](#keeping-the-players-files)
- [Windowed and other presets](#windowed-and-other-presets)

---

## Old versions of a Steam game

**You want** players to install builds that Steam no longer offers, next to each
other. Whole file: [`old-versions.json`](../examples/old-versions.json).

Steam keeps every build of a game's files as a **manifest**. Name three numbers
and the launcher downloads exactly that build:

```json
{
	"version": "2.0",
	"name": "Big Update",
	"tasks": [
		{
			"type": "download",
			"source": "steam",
			"appId": 480,
			"depotId": 481,
			"manifestId": "3183503801510301321"
		}
	]
}
```

**Finding the numbers.** Open the game on [SteamDB](https://steamdb.info/). The
app id is in the address. Under **Depots**, pick the depot with the game's files,
then **Manifests** for its builds by date. A game often has several depots, such
as one per system: add a download for each one you need.

**What players need.** A Steam account that owns the game. For a depot anyone may
download, add `"anonymous": true` and no account is needed.

**If the game needs Steam running,** tell the launcher which game it is:

```json
"launch": { "executable": "Arena.exe", "steam": { "appId": 480 } }
```

## A private server

**You want** a client that connects to your server without the player editing
anything. Whole file: [`private-server.json`](../examples/private-server.json).

Offer the client as a download, then change its files with a **patch**. This one
replaces an address inside a Unity game's code, and writes a config file:

```json
"patches": [
	{
		"id": "server",
		"name": "Connect to our server",
		"tasks": [
			{
				"type": "patch",
				"kind": "assembly",
				"file": "Legends_Data/Managed/Assembly-CSharp.dll",
				"replace": [{ "from": "login.legends.example", "to": "play.example.com" }]
			},
			{
				"type": "patch",
				"kind": "ini",
				"file": "config/network.ini",
				"create": true,
				"set": [
					{ "path": ["Server", "Host"], "value": "play.example.com" },
					{ "path": ["Server", "Port"], "value": 7777 }
				]
			}
		]
	}
]
```

**Which kind of patch?**

| The address is in... | Use |
| --- | --- |
| A config file | `ini`, `json`, `yaml`, `keyvalues`, `xml` or `text` |
| A Unity game with `Managed/Assembly-CSharp.dll` | `assembly` |
| A Unity game with `il2cpp_data/Metadata/global-metadata.dat` | `metadata` |
| Any other program file | `delta`, with a file you patched yourself |

**The rest of the example** also:

- keeps the player's `controls.ini` through updates (`keep`)
- checks an anti-cheat file before every launch (a mod with `"when": "launch"`)
- shows **Website** and **Discord** buttons (`links`)

**A join link for your website** starts the game right on your server, if the game
takes the address as an argument:

```text
launchleg://apps/myserver.legends/instances/1.7/launch?args=-connect%20play.example.com:7777
```

## A modded game

**You want** a mod loader, plugins that need it, and settings players change in
the launcher. Whole file: [`modded.json`](../examples/modded.json).

**The loader** is on by default. `keep` protects the configs players edit:

```json
{
	"id": "bepinex",
	"name": "BepInEx",
	"group": "loader",
	"default": true,
	"launch": {
		"env": [{ "name": "WINEDLLOVERRIDES", "value": "winhttp=n,b", "os": "linux" }]
	},
	"tasks": [
		{
			"type": "download",
			"source": "release",
			"repo": "BepInEx/BepInEx",
			"release": "v5.4.23.2",
			"file": "regex:^BepInEx_win_x64_.*[.]zip$",
			"extract": true
		}
	],
	"keep": ["BepInEx/config/"],
	"remove": ["BepInEx/cache/", "BepInEx/LogOutput.log"]
}
```

The variable is for Linux, where Wine has to be told to load the `winhttp.dll`
that BepInEx brings.

**A plugin** says it needs the loader. Turning it on turns BepInEx on too:

```json
{
	"id": "freecam",
	"name": "Free camera",
	"requires": ["bepinex"],
	"tasks": [
		{ "type": "download", "source": "https", "url": "https://example.com/FreeCam.dll", "path": "BepInEx/plugins/" }
	]
}
```

**A setting** gives players a number field, and writes it into the plugin's config:

```json
"settings": [
	{
		"type": "number",
		"id": "max-players",
		"name": "Players in a party",
		"default": 8,
		"min": 4,
		"max": 16,
		"integer": true,
		"targets": [
			{ "type": "config", "file": "BepInEx/config/BiggerParties.cfg", "format": "ini", "path": ["General", "MaxPlayers"] }
		]
	}
]
```

The whole file also has two loaders of which only one can be on, and a plugin with
versions to pick from. See [Mods](mods.md) for everything they can do.

> **To see all of it working,** add
> [`mods-test-registry.json`](../examples/mods-test-registry.json) to your
> launcher. Its downloads are tiny text files, so it installs in seconds.

## Console games with an emulator

**You want** players to install a console game and press **Launch**, without
setting up an emulator. Whole file: [`emulator.json`](../examples/emulator.json).

The emulator is a **tool**. It says which platforms it opens, and how:

```json
"tools": [
	{
		"id": "homebrew.eden",
		"name": "Eden",
		"platforms": ["switch"],
		"assets": { "logo": "https://example.com/eden/icon.png" },
		"launch": { "executable": { "windows": "eden.exe", "linux": "eden.AppImage" } },
		"run": { "args": ["-f", "-g", "{file}"] },
		"keep": ["user/"],
		"tasks": []
	}
]
```

The game names its `platform`, and a `file` in place of an executable:

```json
{
	"id": "homebrew.starhopper",
	"name": "Star Hopper",
	"platform": "switch",
	"launch": { "file": "regex:^BASE/.*[.](nsp|xci)$" }
}
```

If the emulator is missing, the launcher offers to install it along with the game.
The whole file adds the emulator's downloads, a game update and a DLC.
[Tools](tools.md) explains the rest.

---

## Windows and Linux builds

Mark each download with its `os`, and name an executable for each system. Files
without `os` go to both:

```json
{
	"launch": { "executable": { "windows": "game.exe", "linux": "game.x86_64" } },
	"instances": [
		{
			"version": "2.0",
			"tasks": [
				{ "type": "download", "source": "https", "os": "windows", "url": "https://example.com/game-win.zip", "extract": true },
				{ "type": "download", "source": "https", "os": "linux", "url": "https://example.com/game-linux.zip", "extract": true },
				{ "type": "download", "source": "https", "url": "https://example.com/maps.zip", "path": "maps/", "extract": true }
			]
		}
	]
}
```

Linux players get the native build, and can choose the Windows one through
Proton.

## Several places to download from

A `choice` asks the player while installing. Tasks outside it always run:

```json
"tasks": [
	{
		"type": "choice",
		"id": "source",
		"name": "Download source",
		"options": [
			{
				"id": "steam",
				"name": "Steam",
				"description": "Needs a Steam account that owns the game",
				"default": true,
				"tasks": [{ "type": "download", "source": "steam", "appId": 480, "depotId": 481, "manifestId": "1002003004005006007" }]
			},
			{
				"id": "torrent",
				"name": "Torrent",
				"tasks": [{ "type": "download", "source": "torrent", "url": "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567", "size": 5368709120 }]
			}
		]
	},
	{ "type": "download", "source": "https", "url": "https://example.com/community-fix.zip", "extract": true }
]
```

## A big archive in parts

For a host with a size limit. `url` is the first part and `parts` has the others,
in order:

```json
{
	"type": "download",
	"source": "https",
	"url": "https://example.com/game.part1.rar",
	"parts": ["https://example.com/game.part2.rar", "https://example.com/game.part3.rar"],
	"extract": { "stripRoot": true, "password": "game-files" }
}
```

This also works with [download pages](downloads.md#download-page-page) and
releases.

## Always the newest GitHub release

Leave `release` out and players get an update whenever you publish a release. No
change to the registry is needed:

```json
{
	"type": "download",
	"source": "release",
	"repo": "example/my-mod",
	"file": "regex:^MyMod-.*[.]zip$",
	"extract": true
}
```

To stay on one release, add its tag: `"release": "v1.4.0"`.

## An API that knows the newest file

If `https://example.com/api/latest` answers with
`{ "build": 512, "files": [{ "url": "https://cdn.example.com/game-512.zip" }] }`:

```json
{
	"type": "download",
	"source": "request",
	"url": "https://example.com/api/latest",
	"key": "files.0.url",
	"extract": true
}
```

Players get an update when the address in the answer changes.

When the answer lists many files in no fixed order, pick one by its name. The
answer can also give the hash and size:

```json
{
	"type": "download",
	"source": "request",
	"url": "https://example.com/latest/release.json",
	"match": { "list": "assets", "field": "name", "value": "regex:^App-Windows-.*[.]zip$" },
	"key": "browser_download_url",
	"checksumKey": "digest",
	"sizeKey": "size",
	"extract": true
}
```

## A game that comes as an installer

Download the installer into a folder of its own, run it, and clean up after:

```json
"tasks": [
	{ "type": "download", "source": "https", "url": "https://example.com/setup.zip", "path": "_launcher-setup/", "extract": true },
	{ "type": "patch", "kind": "program", "folder": "_launcher-setup/", "cleanup": true, "args": ["/DIR={installDir}"] }
]
```

`{installDir}` tells the installer where to put the game. `/DIR=` is for Inno
Setup; NSIS takes `/D={installDir}` as its last argument. The launcher asks the
player before it runs. Windows only.

## A file that must be fresh on every launch

Make it a default mod with `"when": "launch"`:

```json
{
	"id": "anticheat",
	"name": "Anti-cheat",
	"default": true,
	"when": "launch",
	"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/anticheat.dll", "path": "plugins/" }]
}
```

It's downloaded again only after it changed, as long as your server sends an
`ETag` (most do). Behind a CDN, keep the cache time short, or purge the file when
you replace it.

**The player agrees to it first.** Installing the game counts as a yes. One you add
later is asked about before the next launch. Players who don't let the launcher
download updates by itself are also asked when the mod or its file changes. If your
server gives no checksum, `ETag` or `Last-Modified`, the launcher can't tell, so it
asks them every time. A launcher of your own that
[takes no other registries](../branding/reference.md#what-players-may-add) never asks.

## A game with several clients

The download has the game's data, and each client brings its own program. A
**required** group makes the player pick one while installing:

```json
{
	"modGroups": [{ "id": "client", "name": "Game client", "exclusive": true, "required": true }],
	"mods": [
		{
			"id": "client-a",
			"name": "Client A",
			"group": "client",
			"default": true,
			"launch": { "executable": "ClientA.exe" },
			"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/client-a.zip", "extract": true }]
		},
		{
			"id": "client-b",
			"name": "Client B",
			"group": "client",
			"launch": { "executable": "ClientB.exe" },
			"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/client-b.zip", "extract": true }]
		}
	]
}
```

## Only one version at a time

For versions that share something outside their folder, such as a server's port:

```json
{
	"singleInstance": true,
	"keep": ["server.cfg", "world/"]
}
```

Installing another version replaces the one that's there, after asking. The files
in `keep` move along to the new version.

## Keeping the player's files

Updates replace files. List the ones that belong to the player, and tell the
launcher where the saves are so it can back them up:

```json
{
	"keep": ["config/controls.ini", "screenshots/", "regex:[.]userprefs$"],
	"saves": [
		{ "base": "documents", "path": "My Games/Arena" },
		{ "path": "profiles/*.sav" }
	]
}
```

See [Kept files](reference.md#kept-files) and [Saves](reference.md#saves).

## Windowed and other presets

Presets are launch options with a name, so players don't have to look them up. In
an exclusive group only one can be picked:

```json
{
	"presetGroups": [{ "id": "display", "name": "Display mode", "exclusive": true }],
	"presets": [
		{ "id": "windowed", "name": "Windowed", "group": "display", "args": "-windowed -w 1280 -h 720" },
		{ "id": "borderless", "name": "Borderless", "group": "display", "args": "-windowed -noborder" },
		{
			"id": "safe",
			"name": "Safe mode",
			"description": "Lowest graphics, for when the game won't start",
			"args": "-safe",
			"env": [{ "name": "GAME_SAFE_MODE", "value": "1" }]
		}
	]
}
```
