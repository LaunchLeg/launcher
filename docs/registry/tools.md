# Tools

A tool is a program that is installed once and opens many games, such as an
emulator. Players see it apart from the games, and get it along with the first
game that needs it.

There's a complete one in [`emulator.json`](../examples/emulator.json).

## How a game finds its tool

1. The game has a `file` in its `launch`, in place of an `executable`.
2. The game has a `platform`, such as `switch`.
3. Every tool with that platform in its `platforms` can open it, from **any** of
   the player's registries.

If there are several, the player picks one. To insist on one, name its id in
`launch.tool`.

```json
{
	"id": "homebrew.starhopper",
	"name": "Star Hopper",
	"platform": "switch",
	"launch": { "file": "regex:^BASE/.*[.](nsp|xci)$", "args": "-u 1" }
}
```

`file` is a path, or `regex:` and a pattern of which the first match is used.

## Fields

A tool goes in the registry's `tools`.

| Field | Type | |
| --- | --- | --- |
| **`id`** | string | Unique everywhere, like an app's |
| **`name`** | string | |
| **`assets`** | object | **`logo`**. `card`, `background` and `icon` fall back to it. |
| **`tasks`** | [Task](reference.md#tasks)[] | What installing it does |
| `platforms` | string[] | The [platforms](reference.md#tags-and-platforms) it opens |
| `launch` | [Launch](reference.md#launch) | How it starts by itself |
| `presets`, `presetGroups` | | [Presets](reference.md#presets) to pick from. See [below](#presets). |
| `run` | object | `args`: how it opens a game. Without it, it opens none. |
| `gamesFolder` | string | `required` (the default) or `any`. See [below](#where-games-go). |
| `keep` | string[] | Its settings and saves, so updates leave them alone |
| `description`, `links` | | As for an app |

### `run.args`

| Placeholder | Becomes |
| --- | --- |
| `{file}` | The game's file. Needed. |
| `{gameDir}` | The game's folder |
| `{installDir}` | The tool's folder |
| `{gamesDir}` | The folder with all its games |
| `{args}` | The game's own launch arguments. They come last if you leave it out. |

```json
"run": { "args": ["-f", "{args}", "-g", "{file}"] }
```

### Presets

A tool's presets work as an app's, and count for every game it opens. Players pick
them in the tool's settings, or next to **Launch** on the page of such a game. Switching
one downloads nothing, unlike a [choice](reference.md#choice), so use them for
builds that are all installed:

```json
"launch": { "executable": "canary.exe" },
"presetGroups": [{ "id": "build", "name": "Build", "exclusive": true }],
"presets": [
	{ "id": "netplay", "name": "Netplay", "group": "build", "executable": "netplay.exe" },
	{ "id": "windowed", "name": "Windowed", "args": "--fullscreen=false" }
]
```

## Where games go

```text
<install folder>/
└── homebrew.eden/
    ├── app/                                 the tool
    └── Games/
        └── homebrew.starhopper/1.0.0/       a game
```

Uninstalling the tool leaves its games.

By default, all games have to be in that `Games` folder, because many emulators
find updates and DLC only in the folders their settings name. If yours needs
nothing but the file it opens, set `"gamesFolder": "any"` and players can choose a
folder for each game.

**Telling the tool about the folder.** `{gamesDir}` also works in the values of a
tool's config patches. This one has Eden look there for updates and DLC:

```json
{
	"type": "patch",
	"kind": "ini",
	"file": "user/config/qt-config.ini",
	"create": true,
	"set": [
		{ "path": ["UI", "Paths\\external_content_dirs\\size"], "value": 1 },
		{ "path": ["UI", "Paths\\external_content_dirs\\1\\path"], "value": "{gamesDir}" }
	]
}
```

If the player moves the games folder, the launcher writes the new one before the
tool starts. In a list that [`xml`](patches.md#xml) adds to, the old one stays.

## Good to know

- Put a game's updates and DLC where the tool looks for them, as
  [mods with a `type`](mods.md#updates-and-dlc). Emulators usually want the files
  as they are, so leave `extract` out.
- Proton, wrapper commands and most variables come from the tool's settings, not
  the game's.
- Test with two games of the same tool open: **Hold to stop** should end only one.
