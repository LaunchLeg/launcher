# Linux

The launcher plays native Linux games, and Windows games through **Proton**, the
layer Steam uses. You don't need Steam installed, but its Proton builds are used
when you have it.

- [Installing the launcher](#installing-the-launcher)
- [Your first Windows game](#your-first-windows-game)
- [Picking a Proton build](#picking-a-proton-build)
- [Options for one game](#options-for-one-game)
- [The Wine prefix](#the-wine-prefix)
- [Native games and runtimes](#native-games-and-runtimes)
- [Games that need Steam running](#games-that-need-steam-running)
- [Problems](#problems)

## Installing the launcher

| Package | For |
| --- | --- |
| `.deb` | Debian, Ubuntu, Linux Mint, Pop!_OS |
| `.rpm` | Fedora, openSUSE |
| `.pkg.tar.zst` | Arch Linux, CachyOS, EndeavourOS, Manjaro. Install it with `sudo pacman -U <file>`. |
| `.AppImage` | Everything else, SteamOS and Bazzite included. Make it executable (`chmod +x`), then run it. |

Files with `arm64` or `aarch64` in their name are for ARM computers. Most games are
made for x64 and don't run there.

The launcher updates itself, except from the Arch package: install the new one over
it. It needs glibc 2.35 or newer, so Ubuntu 22.04, Debian 12 or later. Start the
launcher once so that `launchleg://` links work.

## Your first Windows game

1. **Get Proton.** Install it in Steam, or unpack
   [GE-Proton](https://github.com/GloriousEggroll/proton-ge-custom) into
   `~/.steam/steam/compatibilitytools.d/`.
2. **Install the game.** If it has files for both systems, choose under
   **Platform**. Native Linux files are preferred.
3. **Press Launch.** The first time, the launcher offers to install
   **umu-launcher**. Say yes: it runs Proton the way Steam does, which avoids many
   problems. It needs Python 3.10 or newer, and the first start takes longer.

You can add, update or remove umu-launcher later in **Launcher settings →
Advanced → Compatibility**.

## Picking a Proton build

The launcher finds builds from Steam (native, Flatpak and Snap),
`compatibilitytools.d`, Heroic and Lutris. Missing one you just installed? Press
**Look for Proton builds again** in **Launcher settings → Advanced → Compatibility**, or
point to it with **Custom folder...**.

A game uses the first of these that is set:

1. its own choice, in **Settings → Instance → Proton**
2. your **Default Proton**, in **Launcher settings → Advanced → Compatibility**
3. **Automatic**: the newest stable Valve Proton, then Proton Experimental, then
   the newest GE-Proton

## Options for one game

In **Settings → Instance**. For a game that opens in a tool, set these on the
tool.

| Setting | What it does |
| --- | --- |
| **Proton** | The build for this game |
| **Wrapper command** | Starts the game through another command, such as `gamemoderun mangohud` |
| **Environment variables** | For example `DXVK_HUD=fps` or `PROTON_USE_WINED3D=1` |
| **Steam Linux Runtime** | For [native games](#native-games-and-runtimes) |
| **Proton debug log** | Writes a detailed log. It slows the game down, so turn it off afterwards. |

## The Wine prefix

The prefix is the small Windows that Proton makes for a game: its `C:` drive and
registry, and often its saves. Each version has its own, in `.proton` inside the
game's folder, unless you set another **Prefix folder**.

| Button | Use it to... |
| --- | --- |
| **Open winecfg** | Change the Windows version, graphics or audio the game sees |
| **Winetricks → Run** | Install Windows components: type `corefonts` or `vcrun2022`. Start the game once first. |
| **Reset prefix** | Start over with a fresh one. **Saves inside it are deleted**, so back them up first. |

## Native games and runtimes

Many Linux games are built for a **Steam Linux Runtime** and only start inside
it. The registry picks the right one, and you can change it per version.

| Runtime | Where it comes from |
| --- | --- |
| **1.0 (scout)**, for most older games | Steam, or the **Download** button in **Launcher settings → Advanced → Compatibility** |
| **2.0 (soldier)**, **3.0 (sniper)**, **4.0** | Steam, or umu-launcher on the first start |

## Games that need Steam running

Some games only work while Steam runs. Start Steam and sign in, then launch the
game. If Steam is installed, the launcher runs such a game with Proton directly,
because umu-launcher would hide Steam from it.

## Problems

| Problem | Try this |
| --- | --- |
| "No Proton build was found" | Install Proton (see [above](#your-first-windows-game)), then **Look for Proton builds again** |
| "The chosen Proton build is no longer there" | Pick another in **Settings → Instance → Proton** |
| A runtime "was not found" | Install umu-launcher, or that runtime in Steam. For scout, use its **Download** button. |
| "umu-launcher needs Python 3.10 or newer" | Update Python, install your distribution's umu-launcher, or run Proton directly |
| The game starts, then closes | Try another Proton build, then **Reset prefix**. Turn on **Proton debug log** and read the newest log. |
| Missing fonts or libraries | Install `corefonts` or `vcrun2022` with **Winetricks** |
| The game says Steam isn't running | Start Steam and sign in first |
| The launcher closes as it starts, with "Error 71" in a terminal | Update it. If it still does, start it with `WEBKIT_DISABLE_DMABUF_RENDERER=1 launchleg`. |
| Links don't open the launcher | Start it once. If you moved the AppImage, start it from its new place. |

More in [Troubleshooting](troubleshooting.md).
