# Patches

Patch tasks change files that are already there. Each has `"type": "patch"` and a
`kind`:

| `kind` | What it does |
| --- | --- |
| [`ini`, `json`, `yaml`, `keyvalues`](#config-files-ini-json-yaml-keyvalues) | Sets and removes values in a config file |
| [`xml`](#xml) | The same in an XML file, and adds entries to its lists |
| [`text`](#text) | Finds and replaces in any text file |
| [`assembly`, `metadata`](#unity-games-assembly-metadata) | Replaces text inside a Unity game's code |
| [`delta`](#binary-differences-delta) | Turns a file into another version of it |
| [`files`](#files) | Copies, moves and deletes files |
| [`script`](#script) | Runs a script |
| [`program`](#program) | Runs an installer or another program |

## Where to put them

| In... | Runs | For |
| --- | --- | --- |
| A version's `tasks` | While installing, between its downloads | One version |
| The app's `patches` | After installing, or before every launch | Several versions |
| A mod's `tasks` | When the mod is turned on | Changes a player can turn off |
| A mod's `cleanup` | When the mod is turned off | Undoing what a script did |

They run again after an update or **Verify files**, since those bring the original
files back.

### The app's `patches`

| Field | Type | |
| --- | --- | --- |
| **`id`** | string | Unique in the app |
| **`tasks`** | patch task[] | At least one |
| `name`, `description` | string | The name shows while it runs |
| `when` | string | `install` (the default) or `launch`, for before every launch |
| `instances` | string[] | Only for these versions |
| `os` | [systems](reference.md#systems) | |

If a launch patch fails, the game doesn't start.

```json
"patches": [
	{
		"id": "server",
		"name": "Connect to our server",
		"instances": ["1.7"],
		"tasks": [
			{ "type": "patch", "kind": "ini", "file": "network.ini", "set": [{ "path": ["Server", "Host"], "value": "play.example.com" }] }
		]
	}
]
```

Don't patch a mod's files here: these run before mods are installed. Use the mod's
own `tasks`.

**Every task** can have an `os`. Tasks that change a file can have
`"optional": true`, which skips a missing file instead of failing.

## Config files: `ini`, `json`, `yaml`, `keyvalues`

These change only the values you name. Comments, order and formatting stay.

```json
{
	"type": "patch",
	"kind": "json",
	"file": "config/server.json",
	"set": [
		{ "path": ["server", "host"], "value": "play.example.com" },
		{ "path": ["server", "ports", 0], "value": 7777 }
	],
	"remove": [["telemetry"]]
}
```

| Field | |
| --- | --- |
| **`file`** | The file to change |
| `set` | Values to write. Missing keys are added. |
| `remove` | Keys to delete |
| `replace` | Find and replace in all text values, as in [`text`](#text) |
| `create` | Makes the file if it isn't there |

At least one of `set`, `remove` and `replace` is needed. They run as replace, set,
remove.

A **path** is the list of keys that lead to a value. A number is a place in a list,
counted from 0.

| Kind | Notes |
| --- | --- |
| `ini` | `["Section", "key"]`, or `["key"]` for one above the first section |
| `json` | Comments are allowed |
| `yaml` | One document. Files with anchors, aliases, tags or merge keys are refused. |
| `keyvalues` | Valve's `.vdf` and `.acf`. `true` and `false` become `1` and `0`; lists and `null` can't be set. |

Files must be UTF-8 and at most 16 MiB.

## `xml`

Works as the kinds above, with paths of its own and `add`. This one tells Cemu
where its games are and leaves the player's own folders in the list:

```json
{
	"type": "patch",
	"kind": "xml",
	"file": "portable/settings.xml",
	"create": true,
	"set": [{ "path": ["content", "check_update"], "value": false }],
	"add": [{ "path": ["content", "GamePaths", "Entry"], "value": "{gamesDir}" }]
}
```

A **path** is the names of the elements, from the root one on:

| Path | Leads to |
| --- | --- |
| `["content", "fullscreen"]` | The text of `<fullscreen>` |
| `["content", "GamePaths", "Entry", 1]` | The second `<Entry>`. Without a number, the first. |
| `["content", "Graphic", "@api"]` | The `api` attribute of `<Graphic>` |

| Field | |
| --- | --- |
| `set` | Texts to write: a string, number, `true` or `false`. An element with others in it can't be set. |
| `add` | Elements to add, each unless one with that name already has all of `value`. It can be an object: `"@name"` is an attribute, `"#text"` the text, any other key an element inside. |
| `remove` | Elements or attributes to delete |
| `replace` | Find and replace in all texts and attributes |

At least one of them is needed. They run as replace, set, add, remove. Launchers
from before this kind ask for an update.

## `text`

For text files that are none of the above:

```json
{
	"type": "patch",
	"kind": "text",
	"file": "autoexec.cfg",
	"replace": [{ "from": "^name .*$", "to": "name \"Player\"", "regex": true }]
}
```

`replace` is a list of `from` and `to`. With `"regex": true`, `from` is a regular
expression, where `^` and `$` are the start and end of a line. `to` is written as
it is, so `$1` has no meaning.

## Unity games: `assembly`, `metadata`

Replace text inside the game's code, most often a server address:

```json
{
	"type": "patch",
	"kind": "metadata",
	"file": "Game_Data/il2cpp_data/Metadata/global-metadata.dat",
	"replace": [{ "from": "api.example.com", "to": "api.my-server.net" }]
}
```

| Kind | File |
| --- | --- |
| `assembly` | `<Game>_Data/Managed/Assembly-CSharp.dll` and other .NET files |
| `metadata` | `<Game>_Data/il2cpp_data/Metadata/global-metadata.dat` |

`replace` works as in `text`, on each piece of text in the code. The new text can
be longer or shorter.

## Binary differences: `delta`

Ship only the difference between two versions of a file, made with `bsdiff`:

```sh
bsdiff original.dll patched.dll assembly.bsdiff
```

```json
"tasks": [
	{ "type": "download", "source": "https", "url": "https://example.com/assembly.bsdiff", "path": "patches/assembly.bsdiff" },
	{
		"type": "patch",
		"kind": "delta",
		"file": "Game_Data/Managed/Assembly-CSharp.dll",
		"diff": "patches/assembly.bsdiff",
		"source": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
		"result": "sha256:1111111111111111111111111111111111111111111111111111111111111111"
	}
]
```

| Field | |
| --- | --- |
| **`file`** | The file to change |
| **`diff`** | The patch file, brought by an earlier download |
| `source` | The original's hash. **Always give it:** without it, a patch for the wrong version breaks the file. |
| `result` | The patched file's hash |

Only the classic `BSDIFF40` format works, not xdelta.

## `files`

```json
{
	"type": "patch",
	"kind": "files",
	"steps": [
		{ "op": "move", "from": "loader-1.2/", "to": "BepInEx/plugins/" },
		{ "op": "copy", "from": "extras/winhttp.dll", "to": "winhttp.dll" },
		{ "op": "delete", "files": ["intro.mp4", "regex:[.]log$"] },
		{ "op": "folder", "path": "saves" }
	]
}
```

| `op` | Fields |
| --- | --- |
| `copy`, `move` | **`from`**, **`to`**, `flatten` (`true` leaves out the folders the files are in), `overwrite` (`false` leaves files that are there), `optional` |
| `delete` | **`files`** |
| `folder` | **`path`** |

A path that ends in `/` is a folder. `from` and `files` also take `regex:`
patterns, as in [file lists](reference.md#paths-and-file-lists). A folder or a
pattern needs a folder to go to.

With `flatten`, all files land right in `to`, wherever they were. This suits
programs that don't look into subfolders:

```json
{ "op": "move", "from": "regex:^_bios/.*[.]bin$", "to": "bios/", "flatten": true }
```

Two files of the same name fail the patch, so neither is lost.

## `script`

```json
"tasks": [
	{ "type": "patch", "kind": "script", "shell": "powershell", "run": "New-Item -ItemType Directory -Force saves" },
	{ "type": "patch", "kind": "script", "shell": "sh", "run": "mkdir -p saves" }
]
```

| Field | |
| --- | --- |
| **`shell`** | `cmd` or `powershell` on Windows, `sh` or `bash` on Linux |
| `run` or `file` | The script itself, or a script file in the version's folder. One of the two. |
| `args` | A list of arguments |

- It runs in the version's folder, which is also in `LAUNCHER_INSTANCE_DIR`.
- **The player sees the whole script and has to agree** before it first runs, and
  again when it changes. They aren't shown other files it runs. Keep it short and
  readable.
- **Give one for each system.** What counts is the player's system, so Linux runs
  `sh` and `bash` even for the Windows files.
- Any exit code but 0 is a failure.
- What a script does can't be undone, and it runs again after updates. Make it
  safe to repeat.

If another kind can do the job, use that: no question is asked, and it can be
undone.

## `program`

Runs an `.exe`, `.bat` or `.cmd` in a window of its own, and waits until it closes.
Windows only. [Example](examples.md#a-game-that-comes-as-an-installer)

| Field | |
| --- | --- |
| `file` | The program. When not set, the launcher looks for one and the player confirms it. |
| `folder` | Where the installer is, so the launcher looks only there |
| `cleanup` | Deletes `folder` once the program is done |
| `args` | A list of arguments. `{installDir}` becomes the version's folder. |

- **The player is asked every time** it runs.
- Exit codes other than 0 are failures, except 3010 and 1641 (restart needed).
- In a batch file, use `start /wait`, or the launcher goes on too early.

## Undoing

The launcher keeps the original of every file a patch changes.

- **A patch that fails** puts everything back as it was.
- **A mod that's turned off** gets its changes undone.
- **The app's patches and a version's tasks** stay once they worked. **Verify
  files** brings the originals back.
- **Scripts and programs** can't be undone.

Try yours with **Settings → Instance → Preview changes**, which shows what would
change without writing anything.
