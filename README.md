<p align="center">
  <img src="branding/launchleg/github/banner.svg" alt="LaunchLeg: open-source game launcher for Windows and Linux" width="100%">
</p>

<p align="center">
  An open-source game launcher for Windows and Linux.<br>
  Add a registry, and its games are ready to install, update and mod.
</p>

<p align="center">
  <a href="https://launchleg.simonb50.xyz/">Website</a>
</p>

---

LaunchLeg has no store and no fixed list of games. Its games come from
**registries**: JSON files that say which games there are, where their files come
from and how to start them. Anyone can write one, host it anywhere and share it
with a link.

- **As a player,** you add the registries you trust, and their games show up in
  your launcher. It takes care of downloads, updates, mods and launching.
- **As a publisher,** you write one file and your players get a full launcher for
  your game. It fits a community that keeps an old game alive, a modding group or a
  private server. There's no server software to run and no approval to wait for.

## What it does

- **Open registries.** Add as many as you like, from a link, an address or a file.
  They refresh by themselves, so new games and updates just appear.
- **Downloads from many places.** Steam, plain web links, file hosts, GitHub
  releases and torrents, with a queue you can pause and resume.
- **Mods with a switch.** Turn them on and off, set their options, and share your
  setup as a profile.
- **Updates and repairs.** See what has an update, and fix damaged files with
  one button.
- **Save backups** before anything changes your game.
- **Any version you need.** A registry can offer older builds next to the newest.
- **Windows games on Linux,** through Proton.
- **English, Italian, Polish and Russian.**

## Get started

1. **Install the launcher** from
   [Releases](https://github.com/LaunchLeg/launcher/releases): the `.exe` on Windows,
   or [the package for your Linux](docs/guide/linux.md#installing-the-launcher). You
   can also [build it](#build-it-yourself).
2. **Add a registry.** Press **Add registry** and paste its address, or open the
   link from the registry's website.
3. **Install and play.** Pick a game and a version, press **Download**, then
   **Launch**.

[Getting started](docs/guide/getting-started.md) shows each step in more detail.

## A registry in 20 lines

This is all it takes to offer a game:

```json
{
	"id": "example",
	"name": "Example Games",
	"description": "Classic builds of My Game",
	"apps": [{
		"id": "example.mygame",
		"name": "My Game",
		"assets": {
			"logo": "https://example.com/icon.png",
			"card": "https://example.com/card.png",
			"background": "https://example.com/background.png"
		},
		"launch": { "executable": "MyGame.exe" },
		"instances": [{
			"version": "1.0",
			"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/mygame-1.0.zip", "extract": true }]
		}]
	}]
}
```

Upload it, and share a link that adds it to the launcher:

```text
launchleg://registries/add?url=https%3A%2F%2Fexample.com%2Fregistry.json
```

From there, a registry can also patch game files, offer mods with settings, let
players choose where to download from, or bring an emulator along.
[Your first registry](docs/registry/first-registry.md) builds one step by step,
and [Examples](docs/registry/examples.md) has ready-made ones to copy.

Want your own name on it too? [Branding](docs/branding/README.md) turns the
launcher into yours, with your registry built in.

## Documentation

| I want to... | Start here |
| --- | --- |
| Install, play and mod games | [Player guide](docs/README.md#for-players) |
| Fix a problem | [Troubleshooting](docs/guide/troubleshooting.md) |
| Publish games for others to install | [Registries](docs/registry/README.md) |
| Ship a launcher under my own name | [Branding](docs/branding/README.md) |
| Work on the code | [Development](docs/development/README.md) |

## Build it yourself

You need Node.js 22.12 or newer, Yarn 1, stable Rust and the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
yarn install
yarn tauri dev      # run it
yarn tauri build    # make installers, in src-tauri/target/release/bundle
```

More in [Development](docs/development/README.md).

## License

[MIT](LICENSE). Installers include the licences of the software LaunchLeg is built
with, in `THIRD-PARTY-LICENSES.txt`.

RAR archives are unpacked with RARLAB's UnRAR, built from source through the
[unrar-ng-sys](https://crates.io/crates/unrar-ng-sys) crate. Its license asks for
this paragraph:

> UnRAR source code may be used in any software to handle RAR archives
> without limitations free of charge, but cannot be used to develop RAR
> (WinRAR) compatible archiver and to re-create RAR compression algorithm,
> which is proprietary. Distribution of modified UnRAR source code in separate
> form or as a part of other software is permitted, provided that full text of
> this paragraph, starting from "UnRAR source code" words, is included in
> license, or in documentation if license is not available, and in source code
> comments of resulting package.
