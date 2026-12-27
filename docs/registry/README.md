# Registries

A registry is a JSON file that lists games: which versions there are, where the
files come from and how to start them. Host the file, share its address, and
anyone can install your games through the launcher.

**New here?** Follow [Your first registry](first-registry.md). **Know what you
want?** Look for it in [Examples](examples.md).

| Page | For |
| --- | --- |
| [Your first registry](first-registry.md) | Building one step by step |
| [Examples](examples.md) | Whole setups you can copy |
| [Publishing](publishing.md) | Checking, testing, hosting, updating |
| [Reference](reference.md) | Fields of the registry, games, versions, launch options |
| [Downloads](downloads.md) | Where files come from, archives, checksums |
| [Mods](mods.md) | Mods, updates and DLC |
| [Patches](patches.md) | Changing files, running scripts and installers |
| [Tools](tools.md) | Emulators and other programs games open in |

## How it's built

```text
registry
├── apps                      a game
│   ├── launch                how it starts
│   ├── presets               launch options to pick from
│   ├── mods                  optional extras
│   ├── patches               changes to the game's files
│   └── instances             a version, installed in its own folder
│       └── tasks             what installing it does, in order
└── tools                     programs shared by games, such as emulators
```

**Tasks** do the work. There are three types:

| Type | What it does | Example |
| --- | --- | --- |
| `download` | Brings files | A zip from your server, a Steam depot, a torrent |
| `patch` | Changes files that are there | Put your server's address in a config file |
| `choice` | Lets the player pick between lists of tasks | "Steam" or "Torrent" |

Versions, mods and tools all have `tasks`. They run one after another, and one
that fails stops the rest.

## Good to know

**Everything stays in the game's folder.** Paths in a registry are relative to
it, and the launcher refuses any that lead outside.

**Systems.** The launcher runs on Windows and Linux. Give a task
`"os": "windows"` or `"os": "linux"` when it's only for one system's files.
Without `os` it's for both. Linux can also run the Windows files through Proton,
so a Windows-only game works there too.

**Ids are forever.** The launcher remembers installs and choices by the ids you
write: of games, versions, mods, presets, settings and options. Change one after
release and players lose what was saved under it. Only games and versions can get
[new ids](reference.md#new-ids). Names and descriptions can change any time.

**Players come first.** The launcher shows every script before it runs, asks
before each program, and never clicks through a download site for the player.

## How the launcher uses it

- **Adding.** Players paste the registry's address, open a
  [link](publishing.md#share-it), or pick a file from their computer. A
  [brand](../branding/README.md) can also come with one built in.
- **Refreshing.** Registries are read again when the launcher starts, every 10
  minutes by default, and on **Refresh now**. That is how your changes reach
  players. A registry shows as soon as it is read; its checksum addresses and
  releases are looked up in the background.
- **Offline.** The launcher keeps a copy of the registry, and the images of
  installed games.
- **Mistakes.** A game or tool with an error in it is left out, with a warning for
  the player; one they already had stays as it was before. When the error is
  elsewhere in the file, the whole registry is refused and the last good copy stays
  in use. [Check yours](publishing.md#check-it) before you
  upload it.
- **Newer features.** A task type that a player's launcher doesn't know doesn't
  break the registry. That version or mod just asks them to update.
