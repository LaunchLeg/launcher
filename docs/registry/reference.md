# Registry reference

Every field of the registry, its games and versions. Fields in **bold** are
required, and all others are optional.

- [Registry](#registry)
- [App](#app)
- [Instance](#instance)
- [Notices](#notices)
- [New ids](#new-ids)
- [Images](#images)
- [Launch](#launch)
- [Presets](#presets)
- [Groups](#groups)
- [Tasks](#tasks)
- [Choice](#choice)
- [Systems](#systems)
- [Kept files](#kept-files)
- [Saves](#saves)
- [Paths and file lists](#paths-and-file-lists)
- [Tags and platforms](#tags-and-platforms)
- [Text](#text)

On their own pages: [downloads](downloads.md), [mods](mods.md),
[patches](patches.md) and [tools](tools.md).

## Registry

| Field | Type | |
| --- | --- | --- |
| **`id`** | string | Unique among registries. Adding one with the same id replaces it. |
| **`name`** | string | Shown in the settings |
| **`description`** | string | Shown in the settings |
| **`apps`** | [App](#app)[] | The games. May be empty. |
| `tools` | [Tool](tools.md)[] | Programs that games open in |
| `notices` | [Notice](#notices)[] | Announcements about the whole registry |

## App

A game.

| Field | Type | |
| --- | --- | --- |
| **`id`** | string | Unique everywhere, so start it with your registry's id: `example.mygame`. Used in folder names and links, so no slashes. |
| **`name`** | string | Games with the same name and platform in several registries show as one |
| `steamAppId` | number | The game's app id on Steam. Games with the same one show as one whatever their names, and games with different ones never do. `launch.steam.appId` counts when this is not set, unless it is 480. It must be right: a wrong one shows two games as one. |
| **`assets`** | object | See [Images](#images) |
| **`instances`** | [Instance](#instance)[] | The versions |
| `description` | string | Shown under the title. [Formatted](#text). |
| `developer` | string | Who made the game, shown on its page |
| `releasedAt` | string | The day it came out, as `YYYY-MM-DD`. Shown on its page, and Browse can sort by it. |
| `notice` | [Notice](#notices) | A message on its page |
| `renamedFrom` | string[] | The ids it had before. See [New ids](#new-ids). |
| `launch` | [Launch](#launch) | How the game starts |
| `platform` | string | The console it was made for. See [Platforms](#tags-and-platforms). |
| `tags` | string[] | See [Tags](#tags-and-platforms) |
| `links` | object | `website` and `discord`: addresses for buttons on the game's page |
| `screenshots` | string[] | Addresses of pictures, shown on the game's page. See [Images](#images). |
| `news` | [News](#news)[] | Announcements and lists of changes |
| `presets`, `presetGroups` | [Preset](#presets)[], [Group](#groups)[] | Launch options to pick from |
| `mods`, `modGroups` | [Mod](mods.md)[], [Group](#groups)[] | Optional extras |
| `modSources` | list | [Sites players can add mods from](mods.md#mods-from-other-sites) |
| `patches` | [Patch](patches.md)[] | Changes to the game's files |
| `keep` | string[] | Files that belong to the player. See [Kept files](#kept-files). |
| `saves` | [Save](#saves)[] | Where the saves are |
| `singleInstance` | boolean | Only one version installed at a time. See the [example](examples.md#only-one-version-at-a-time). |

## Instance

A version of a game.

| Field | Type | |
| --- | --- | --- |
| **`version`** | string | Such as `1.0`, a build number or `beta`. Unique in the app, and used in the folder's name, so no slashes. |
| **`tasks`** | [Task](#tasks)[] | What installing it does |
| `name` | string | The title. The app's name when not set. |
| `description` | string | Replaces the app's |
| `notice` | [Notice](#notices) | A message on this version's page, after the app's |
| `renamedFrom` | string[] | The versions it was before. See [New ids](#new-ids). |
| `assets` | object | `background`: replaces the app's |
| `launch` | [Launch](#launch) | Adds to the app's |
| `saves` | [Save](#saves)[] | Replaces the app's. An empty list means it has none. |
| `size` | number | What it takes on disk once installed, in bytes. Shown instead of the launcher's estimate. |
| `hidden` | boolean | Left out of the list. Links to it still work. |

## Notices

What players should know now: that a version gets no more fixes, or that a server
is down.

```json
"notices": [
	{
		"text": "Downloads are down for repairs until the evening.",
		"kind": "warning",
		"until": "2026-12-27T20:00:00Z"
	}
]
```

| Field | Type | |
| --- | --- | --- |
| **`text`** | string | What it says. [Formatted](#text). |
| `kind` | string | `info` (the default) or `warning` |
| `url` | string | An `https://` address to read more at |
| `until` | string | When it goes away by itself: a time with its zone, or a day as `YYYY-MM-DD`, to the end of it |

The registry's `notices` show in Browse, on its games' pages and in the settings.
Players can dismiss them there, and one with a new text shows again. The `notice`
of a game or a version stays on its page for as long as it is in the registry.

Players see a notice after the next refresh, within 10 minutes by default.

## New ids

Changing a game's `id` or an instance's `version` makes it something new to the
launcher, unless `renamedFrom` says what it was:

```json
{
	"id": "example.mygame",
	"renamedFrom": ["example.my-game"],
	"instances": [{ "version": "2.0", "renamedFrom": ["beta"] }]
}
```

Players who have it keep their files, saves, settings and play time, and old links
and shortcuts still work. On their computer it stays under the old id, and its
folder isn't moved.

- Leave the old ids in the list for good: someone may come back after a year.
- Don't use an old id for anything else, and don't list one in two places.
- Launchers up to 1.0.0 don't know this field, and see a new game.
- A registry's own id, and those of tools, mods and presets, can't change.

## Images

| Field | Shown | Shape |
| --- | --- | --- |
| **`logo`** | In sidebars | Square |
| **`card`** | As the tile in the game list | 467 × 181, or the same proportions |
| **`background`** | Behind the game's page | Large and wide |
| `icon` | In Discord and on shortcuts. `logo` when not set. | Square PNG, JPEG or WebP, 512 to 1024 px |

Use `https://` addresses. Any format a browser shows works, and WebP is usually
the smallest. The limit is 32 MB each, but keep them small: everyone who looks at
your registry loads them.

An installed game's images are kept on disk, so they show offline. Only `https://`
ones are, and only when the server answers with an image.

A registry inside a [brand's](../branding/README.md) `public/` folder can also use
paths such as `/mybrand/assets/icon.webp`. Discord can't load those, so see
[`branding/discord`](../../branding/discord/README.md).

`screenshots` take the same addresses. They load when the game's page shows them,
and are never kept on disk.

## News

Announcements and lists of changes, in a card on the game's page. The newest
date comes first, and a dot marks news the player hasn't opened yet.

```json
"news": [
	{
		"title": "Version 1.1 is out",
		"date": "2026-12-23",
		"version": "1.1",
		"text": "- New map\n- Fixed the crash on start",
		"url": "https://example.com/news/1-1"
	}
]
```

| Field | Type | |
| --- | --- | --- |
| **`title`** | string | |
| **`date`** | string | The day it came out, as `YYYY-MM-DD` |
| `text` | string | What it says. [Formatted](#text); `\n` starts a new line. |
| `url` | string | A page with more, opened in the browser |
| `version` | string | The version it is about, shown next to the date |

## Launch

How the game starts. The app's applies to every version; an instance, a mod or a
mod version can add to it.

| Field | Type | |
| --- | --- | --- |
| `executable` | string or object | The file to start. A string is for Windows. For more: `{ "windows": "game.exe", "linux": "game.x86_64" }`. |
| `args` | string or list | Launch arguments |
| `env` | list | Environment variables |
| `steam` | object | `appId` for a game that needs Steam running, and `runtime` for native Linux games. Not in mods. |
| `file`, `tool` | string | For a game that opens [in a tool](tools.md). Not in mods. |

```json
"launch": {
	"executable": { "windows": "Game.exe", "linux": "Game.x86_64" },
	"args": ["-nolog", { "value": "-force-vulkan", "os": "linux" }],
	"env": [{ "name": "GAME_DATA", "value": "{installDir}/data" }],
	"steam": { "appId": 480, "runtime": "sniper" }
}
```

`{installDir}` becomes the version's folder. Quotes keep spaces inside one
argument.

**A variable** has a **`name`** and a **`value`**, and can have:

- `os`: only for these [systems](#systems)
- `append`: adds the value to an earlier one instead of replacing it, with this
  text between them, such as `":"`

**What wins:**

| | Order |
| --- | --- |
| Executable | A mod's, else a preset's, else the instance's, else the app's |
| Arguments | All are used: app, instance, player, presets, mods, link |
| Variables | The last one wins: `steam`, app, instance, presets, mods, player |

### Without an executable

Leave `executable` out if you don't know the file. The launcher then looks for the
game among the installed files, and the player can pick another. It prefers files
near the top of the folder, named like the game, and skips installers, crash
reporters and the like. Naming the file yourself is safer.

Without it, mark Linux downloads with their `os`: untagged ones count as Windows.

### Steam

- **`appId`** sets the variables Steam would, so a Steamworks game knows which
  game it is. Set it only if the game needs the Steam client.
- **`runtime`** is the Steam Linux Runtime a native Linux game was built for:
  `scout` (1.0, most older games), `soldier` (2.0), `sniper` (3.0), `steamrt4`
  (4.0) or `none`. Windows games ignore it.

## Presets

Named launch options that players pick for a version. They can pick several.

| Field | Type | |
| --- | --- | --- |
| **`id`**, **`name`** | string | |
| `args`, `env` | as in [Launch](#launch) | They're added, and replace no arguments |
| `executable` | as in [Launch](#launch) | Another file to start, such as a second build. Install it whichever preset is picked. Not for games a [tool](tools.md) opens. |
| `description` | string | Shown under the name |
| `group` | string | The id of one of the app's `presetGroups` |
| `default` | boolean | On until the player changes the presets |
| `os` | systems | Only offered for these |

A preset needs at least one of `args`, `env` and `executable`.

[Example](examples.md#windowed-and-other-presets)

## Groups

Headings for presets (`presetGroups`) and mods (`modGroups`).

| Field | Type | |
| --- | --- | --- |
| **`id`**, **`name`** | string | |
| `description` | string | Shown under the heading |
| `exclusive` | boolean | Only one of the group can be on |
| `required` | boolean | Mods only, with `exclusive`: the game can't be played without one of them. [Example](examples.md#a-game-with-several-clients) |

## Tasks

`tasks` is a list of steps that run in order. Each is a
[download](downloads.md) (`"type": "download"`), a [patch task](patches.md)
(`"type": "patch"`) or a [choice](#choice) (`"type": "choice"`).

```json
"tasks": [
	{ "type": "download", "source": "https", "url": "https://example.com/game.zip", "extract": true },
	{ "type": "patch", "kind": "ini", "file": "game.ini", "set": [{ "path": ["Network", "Host"], "value": "play.example.com" }] }
]
```

A patch task sees the files of the tasks before it, not of those after. Any task
can have an `os`.

## Choice

Lets the player pick one of several lists of tasks.
[Example](examples.md#several-places-to-download-from)

| Field | Type | |
| --- | --- | --- |
| **`id`** | string | Letters, digits, `.`, `_` and `-` |
| **`name`** | string | Such as "Download source" |
| **`options`** | list | At least one |
| `description`, `os` | | |

Each option has an **`id`**, a **`name`** and its **`tasks`**, and can have a
`description`, an `os`, and `"default": true` on one of them. Without a default,
the first is picked. Options can't hold another choice.

The pick is kept for updates. Players can switch later in the settings, which
downloads the files again.

## Systems

`os` is `"windows"`, `"linux"` or a list of them. It means the system **the files
are for**, not the player's: Linux running the Windows files through Proton uses
the ones marked `windows`.

- Something without `os` is for every system.
- A version is offered for the systems its downloads are marked for, as long as
  there's an executable for them. With nothing marked, the executables decide.
- To set a variable only for Proton, mark it `"os": "linux"`, as with
  `WINEDLLOVERRIDES` in the [modded example](examples.md#a-modded-game).
- `script` and `program` tasks are the exception. See
  [Scripts](patches.md#script).

## Kept files

`keep`, on an app, a mod or a tool, lists files that belong to the player, such as
configs they edit. It takes a [file list](#paths-and-file-lists).

- A kept file is downloaded if it's missing. After that, updates, repairs and mods
  leave it alone.
- Patch tasks of versions and mods change it only once, when it first arrives. The
  app's `patches` and mod settings change it every time.
- Checksums skip it, so an edited file never counts as damaged.
- Uninstalling the game deletes it.

Never list the game's executable: it would never update.

## Saves

`saves` tells the launcher where the saves are, so it can
[back them up](../guide/playing.md#save-backups).

```json
"saves": [
	{ "base": "documents", "path": "My Games/Example" },
	{ "base": "config", "path": "example/saves", "os": "linux" },
	{ "path": "profiles/*.sav" }
]
```

| Field | Type | |
| --- | --- | --- |
| **`path`** | string | A file, or a folder with everything in it. `*` and `?` stand for characters in one name. |
| `base` | string | The folder it's in. `install` when not set. |
| `os` | systems | |

| `base` | Folder |
| --- | --- |
| `install` | The version's folder |
| `home`, `documents` | The player's home and Documents |
| `appData`, `localAppData`, `localLow`, `savedGames` | Windows' Roaming, Local, LocalLow and Saved Games |
| `publicDocuments`, `programData` | Windows' `C:\Users\Public\Documents` and `C:\ProgramData` |
| `config`, `data` | Linux's `~/.config` and `~/.local/share` |
| `steamUserData` | `userdata/<account>` in Steam's folder |

For Windows files on Linux, the Windows folders are the ones in the game's Proton
prefix, so one entry covers both. Name only the saves: you can't take in a whole
base folder, and the limit is 8 GB or 50,000 files.

**Some games save in Steam's folder,** in a folder per account. `steamUserData` is
that of the account Steam signs in to, on Linux too. The path starts with the game's
app id: the one it runs with, as in its `steam_appid.txt`.

```json
"saves": [
	{ "base": "steamUserData", "path": "480/remote/profile.dat" },
	{ "base": "steamUserData", "path": "480/remote/slot*.sav" }
]
```

Backups say which account they are of. When Steam doesn't say which of several
accounts is in use, there is nothing to back up. Launchers up to 1.1.0 ignore this
base.

**Some copies of a game save elsewhere,** because what they use in place of the
store's own service has a folder of its own. List every place the saves can be:
those that aren't there are skipped. When only one version is such a copy, give
that version its own `saves`, which replace the app's.

```json
"saves": [
	{ "base": "documents", "path": "My Games/Example" },
	{ "base": "publicDocuments", "path": "OnlineFix/480/Saves" }
]
```

Write the folder as it is on disk, here with the game's Steam app id.

## Paths and file lists

**Paths** are relative to the version's folder, with `/` between names. No leading
slash, drive or `..`.

**File lists** (`files`, `keep`, `remove`) take:

| Entry | Matches |
| --- | --- |
| `bin/game.dll` | That file, in upper or lower case |
| `BepInEx/config/` | Everything in that folder. Not in a download's `files`. |
| `regex:^bin/.*[.]dll$` | Paths that fit the pattern. Case matters, and it can match anywhere unless you use `^` and `$`. |

In JSON a backslash is written twice, so `[.]` is easier to read than `\\.`.

## Tags and platforms

**Tags** help players filter. The launcher translates `singleplayer`,
`multiplayer`, `online`, `coop`, `lan`, `vr`, `controller` and `server`, and common
kinds of games such as `action`, `adventure`, `shooter` or `open world`: the schema
suggests them all in your editor. Case doesn't matter, and a few other spellings,
like `Role-playing Game` or `Science Fiction`, count as the known tag. Any other
shows as you write it.

**Platforms** are for games not made for the PC. Known ones are `switch`, `3ds`,
`nds`, `wiiu`, `wii`, `gamecube`, `n64`, `snes`, `nes`, `gba`, `gb`, `ps1`, `ps2`,
`ps3`, `ps4`, `ps5`, `psp`, `psvita`, `xbox`, `xbox360` and `dos`. Others show as written.
Leave it out for a PC game: players can list only those, under **PC**.
A game with a platform needs a `launch.file` and a [tool](tools.md).

## Text

The descriptions of games, versions and tools, news and notices can have simple
formatting:

| Write | Get |
| --- | --- |
| An empty line | A new paragraph |
| `- item` at the start of a line | A list |
| `**text**` | Bold |
| `[text](https://example.com)`, or a plain `https://` address | A link |

Everything else shows as you wrote it: HTML, headings and pictures don't work. A
registry's own description is plain text, and so are those of mods and presets.
