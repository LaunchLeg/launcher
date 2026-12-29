# Mods

A mod is an optional extra that players turn on or off for each version. You
define mods on the app, in `mods`. A game's own updates and DLC are mods too.

```json
"mods": [
	{
		"id": "freecam",
		"name": "Free camera",
		"tasks": [
			{ "type": "download", "source": "https", "url": "https://example.com/FreeCam.dll", "path": "BepInEx/plugins/" }
		]
	}
]
```

That's a complete mod. Turning it on downloads the file, and turning it off
removes it.

- [Fields](#fields)
- [Needing and excluding other mods](#needing-and-excluding-other-mods)
- [Versions](#versions)
- [Settings](#settings)
- [Updates and DLC](#updates-and-dlc)
- [What happens when a mod is turned off](#what-happens-when-a-mod-is-turned-off)
- [Mods from other sites](#mods-from-other-sites)

## Fields

| Field | Type | |
| --- | --- | --- |
| **`id`**, **`name`** | string | |
| `description` | string | |
| `tasks` | [Task](reference.md#tasks)[] | What turning it on does |
| `default` | boolean | On until the player turns it off |
| `when` | string | `install` (the default) downloads it once. `launch` checks it [before every launch](examples.md#a-file-that-must-be-fresh-on-every-launch). |
| `instances` | string[] | Only for these versions of the game. All when not set. |
| `type` | string | `mod`, `update` or `dlc`. See [Updates and DLC](#updates-and-dlc). |
| `group` | string | The id of one of the app's `modGroups`. See [Groups](reference.md#groups). |
| `requires`, `conflicts` | list | See [below](#needing-and-excluding-other-mods) |
| `launch` | object | `executable`, `args` and `env` while it's on. See [Launch](reference.md#launch). |
| `versions` | list | See [Versions](#versions) |
| `settings`, `settingGroups` | list | See [Settings](#settings) |
| `keep` | string[] | Files the player may edit. See [Kept files](reference.md#kept-files). |
| `remove` | string[] | Extra files to delete when it's turned off |
| `cleanup` | [patch task](patches.md)[] | Extra steps when it's turned off |

When two mods bring the same file, the later one in your list wins. Players can
change that order.

## Needing and excluding other mods

```json
{
	"requires": ["bepinex", { "mod": "update", "versions": ["1.2.0", "1.3.0"] }],
	"conflicts": ["melonloader"]
}
```

Name a mod by its id, or with the versions that count.

- **`requires`:** turning this mod on turns those on as well. Turning one of them
  off turns this one off.
- **`conflicts`:** the two can't be on together. Writing it on one of them is
  enough.
- If a `default` mod needs another, make that one `default` too.

For "only one of these", an exclusive [group](reference.md#groups) is simpler than
conflicts.

## Versions

```json
{
	"id": "loader",
	"name": "Mod loader",
	"versions": [
		{ "id": "6", "name": "6.0", "default": true, "tasks": [{ "type": "download", "source": "https", "url": "https://example.com/loader-6.zip", "extract": true }] },
		{ "id": "5", "name": "5.4 (old plugins)", "tasks": [{ "type": "download", "source": "https", "url": "https://example.com/loader-5.zip", "extract": true }] }
	]
}
```

Each version has an **`id`** and a **`name`**, and can have a `description`,
`default`, `os`, `launch`, `tasks`, `remove` and `cleanup`. Without a default, the
first is picked.

- The version's tasks run first, then the mod's own. Put what they share in the
  mod's `tasks`.
- A version's `remove` replaces the mod's.
- [Choices](reference.md#choice) work in both. If a version and the mod have a
  choice with the same `id`, their options are joined.

## Settings

Let players change a mod without editing files. A setting has a type, and
**targets** that say where its value goes.

```json
"settings": [
	{
		"type": "toggle",
		"id": "vsync",
		"name": "Vertical sync",
		"default": true,
		"targets": [{ "type": "env", "name": "GAME_VSYNC", "map": { "true": "1", "false": "0" } }]
	},
	{
		"type": "select",
		"id": "region",
		"name": "Server region",
		"options": [
			{ "value": "eu", "name": "Europe" },
			{ "value": "na", "name": "North America" }
		],
		"targets": [{ "type": "args", "value": "-region {value}" }]
	},
	{
		"type": "number",
		"id": "fps",
		"name": "Frame rate limit",
		"default": 60,
		"min": 30,
		"max": 240,
		"integer": true,
		"targets": [{ "type": "config", "file": "cfg/game.ini", "format": "ini", "path": ["Video", "FPS"] }]
	}
]
```

**Every setting** has **`type`**, **`id`**, **`name`** and **`targets`**, and can
have a `description`, an `os`, and a `group` from the mod's `settingGroups`
(`{ "id", "name", "description" }`).

| `type` | Player sees | Its own fields |
| --- | --- | --- |
| `toggle` | A switch | `default` |
| `select` | A list | **`options`** (`value`, `name`, `description`), `default` |
| `text` | A text field | `default`, `placeholder`, `pattern` (a regular expression the whole text must fit) |
| `number` | A number field | **`default`**, `min`, `max`, `step`, `integer` |

| Target | Fields | |
| --- | --- | --- |
| `env` | **`name`**, `value`, `append` | Sets a variable |
| `args` | **`value`** | Adds launch arguments |
| `config` | **`file`**, **`format`**, **`path`**, `value` | Writes into a `json`, `yaml`, `keyvalues` or `ini` file before every launch |

In `value`, `{value}` stands for what the player picked. Every target can also
have:

- `if`: only for these values, such as `[true]` or `["high", "ultra"]`
- `map`: turns values into others, such as `{ "true": "1", "false": "0" }`. `null`
  skips the target.

**A `config` target writes nothing until the player changes the setting,** so the
game's own value stays. `env` and `args` use the default from the start.

## Updates and DLC

Set `type` and they get sections of their own, and can be picked in the install
window. Make a game's updates **one mod with a version for each**:

```json
"mods": [
	{
		"id": "update",
		"type": "update",
		"name": "Game update",
		"default": true,
		"versions": [
			{ "id": "1.2.0", "name": "1.2.0", "default": true, "tasks": [{ "type": "download", "source": "https", "url": "https://example.com/update-1.2.0.nsp", "path": "UPDATE/" }] },
			{ "id": "1.1.0", "name": "1.1.0", "tasks": [{ "type": "download", "source": "https", "url": "https://example.com/update-1.1.0.nsp", "path": "UPDATE/" }] }
		]
	},
	{
		"id": "moon-pack",
		"type": "dlc",
		"name": "Moon pack",
		"requires": [{ "mod": "update", "versions": ["1.2.0"] }],
		"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/moon-pack.nsp", "path": "DLC/" }]
	}
]
```

Apart from where they're shown, they work like any other mod.

## What happens when a mod is turned off

1. Changes its patch tasks and settings made to other files are
   [undone](patches.md#undoing).
2. The files it downloaded are deleted, then the ones in `remove`.
3. Its `cleanup` runs.

Some files stay: the game's own, files another active mod has, kept files, and
files that changed since. So you only need:

- **`remove`** for files the mod makes while it runs, such as logs and caches
- **`cleanup`** for what a script did

## Mods from other sites

`modSources` on the app lets players look for mods on other sites and add them
without leaving the launcher. What they add joins their custom mods, so launchers
without custom mods don't offer it.

```json
"modSources": [
	{ "type": "thunderstore" },
	{ "type": "gamebanana", "game": 6498, "folder": "mods" },
	{ "type": "modrinth", "loader": "fabric", "gameVersion": "1.21.1" }
]
```

| `type` | Fields | |
| --- | --- | --- |
| `thunderstore` | `community`, `steamAppId`, `bundled`, `folder` | Found by the Steam app id, see below |
| `gamebanana` | **`game`**, `folder`, `stripRoot` | `game` is GameBanana's own number, not a Steam app id, from the address: `gamebanana.com/games/<number>` |
| `modrinth` | `loader`, `gameVersion`, `folder` | Minecraft mods. `folder` is `mods` when not set. |

Any of them can have `instances`, the versions of the game it's for. Name each
site once for a version.

**Thunderstore** says itself where files go for games that use BepInEx, MelonLoader
or Unreal's shimloader, and the mod loader comes along with the first mod that
needs it.

- The game is found by the Steam app its files download from or it
  [runs as](reference.md#launch). 480 (Spacewar), which some copies run as, is
  ignored: for those, set `steamAppId` to the game's real id.
- Not every game there has a Steam app id. Name such a game with `community`, from
  its address: `thunderstore.io/c/<community>`. It is used over any app id.
- A game Thunderstore doesn't have isn't offered.
- For games with another loader, set `folder`: every mod gets a folder of its own
  in it.
- If the game or one of your `mods` already brings the loader, list its package in
  `bundled`, such as `["BepInEx-BepInExPack"]`.
- On Linux, Proton loads BepInEx only with the variable `WINEDLLOVERRIDES` set to
  `winhttp=n,b`. Add it to the app's [launch](reference.md#launch) `env`.

**GameBanana** mods don't say what they need or where they go, so set the `folder`
they unpack into.
