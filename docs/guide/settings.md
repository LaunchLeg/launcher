# Settings

A game's **Settings** have five tabs. **Instance** and **Mods** are for the
version you opened, **App** is for the whole game, and **Downloads** and
**Launcher settings** are for everything. The last one is also **Settings** at the
bottom of the main sidebar.

**Search settings** (press **/**) finds a setting of the open page by its name or
description, on any of its tabs. **Ctrl K** finds one from anywhere, and [much more](playing.md#search-everything).

Switches and lists save right away. Text, folders and presets wait for **Apply
changes** at the bottom, and so does everything in **Mods** and **App**.

- [Instance](#instance)
- [App](#app)
- [Launcher settings](#launcher-settings)
- [Downloads](#downloads)

**Mods** has [its own page](mods.md).

## Instance

| Setting | What it does |
| --- | --- |
| **Platform** | Which system's files are installed. To change it, uninstall and install again. |
| **Tool** | The program the game opens in, for games that need one |
| **A choice**, such as "Download source" | Where the files come from, if the registry offers several places. Switching downloads them again. |
| **Install folder** | Where the game is. See [Moving a game](installing.md#moving-a-game). |
| **Size on disk** | What the folder takes |
| **Updates** | What happens when newer files are out, if not what **Game updates** says. See [Updates](installing.md#updates). |
| **Verify files** | See [Repairing a game](installing.md#repairing-a-game) |
| **Saves** | See [Save backups](playing.md#save-backups) |
| **Shortcuts** | Add, update or remove them |
| **Hide in sidebar** | Hides the version from the sidebar and the library |
| **Presets**, **Launch arguments**, **Environment variables** | See [Launch options](playing.md#launch-options). **Replace the arguments before these** drops the registry's and the game-wide ones. |
| **What the game starts with** | The final arguments and variables |
| **File to start** | The program the launcher starts, when it had to guess |
| **Preview changes** | What the registry's patches would change, without changing it |
| **Uninstall** | See [Uninstalling](installing.md#uninstalling) |

A [game you added yourself](playing.md#adding-a-game-from-your-computer) has **Game
details** instead of what is about its files, and **Remove from library**.

On Linux there's also [Proton, a wrapper command, the runtime and the Wine
prefix](linux.md#options-for-one-game).

## App

These apply to every version of the game: **Default launch arguments**,
**Environment variables**, your own **Presets**, and a **Default install folder**
for new versions. For a tool, this tab also has its **Games folder**.

## Launcher settings

They are on four tabs.

**General**

| Setting | Default | What it does |
| --- | --- | --- |
| **Language** | Your system's | English, Italian, Polish or Russian |
| **Interface size** | 100% | From 80% to 150%. **Ctrl** with **+**, **-** or **0** does the same. |
| **Controller navigation** | On | See [Using a controller](playing.md#using-a-controller) |
| **Custom theme** | None | A CSS file with your own look. See [Custom themes](themes.md). |
| **Full screen** | | The covers, order and buttons of the [full screen view](playing.md#full-screen), and whether the launcher opens in it |
| **Keep running in the background** | Off | Closing the window keeps the launcher in the tray, so downloads go on. **Quit** is in the tray icon's menu, and asks first while something downloads. |
| **Start with the computer** | Off | Opens the launcher when you sign in |
| **Start in the tray** | Off | Keeps the window closed then. Needs **Keep running in the background**. |
| **Download notifications** | On | Tells you when an install, update or verify finishes or fails |
| **When a game starts** | Do nothing | Minimize the window, or hide it to the tray |
| **Discord activity** | On | Shows the game you're playing on your Discord profile |
| **Cloud** | | [Saves and settings on several computers](cloud.md) |
| **Check for updates automatically** | On | Looks for a new version of the launcher at startup and every 6 hours. One you turn down stays in the sidebar. |
| **Update channel** | Stable | **Nightly** gets a build of the newest changes every day. See [Nightly versions](#nightly-versions). |
| **About** | | The version, **What's new** in it, and **Check for updates** |

**Downloads**

| Setting | Default | What it does |
| --- | --- | --- |
| **Default install folder** | `Games/<launcher>` | Where new games go |
| **Move installed games** | | See [Moving a game](installing.md#moving-a-game) |
| **Disk space** | | What games, mods, save backups, the cache and logs take. See [Disk space](#disk-space). |
| **Continue downloads at startup** | Off | Goes on with what was in the queue |
| **Download only between** | Off | Two times of the day |
| **Game updates** | | Only tell you about them, download them on their own, or neither. See [Updates](installing.md#updates). |
| **While a game is running** | | Download normally, up to a speed you set, or not at all |
| **Keep the computer awake** | On | While something downloads or installs. The screen can still turn off. |

**Registries** lists where your games come from. See [Looking after your
registries](getting-started.md#looking-after-your-registries).

**Advanced**

| Setting | Default | What it does |
| --- | --- | --- |
| **Backups folder** | The launcher's own | Where [save backups](playing.md#save-backups) of every game are kept |
| **Your data** | | [Take it to another computer](#your-data) |
| **Game logs** | | What each game printed the last time it ran: read, copy or delete it |
| **Report a problem** | | [Saves what a report needs](troubleshooting.md#reporting-a-problem) to one file |
| **Send error reports** | On | Only in launchers that collect them. See [Privacy](files-and-privacy.md#error-reports). |

### Nightly versions

They are built every night from the newest changes, before anyone tried them. One may
not work or may damage your library, so only choose them to help with testing.

- **Your settings and library are copied** before each one is installed, to
  `backups/<version>/` in the [settings folder](files-and-privacy.md#where-things-are).
  The last three copies are kept. To go back to one, close the launcher and copy its
  files over the ones in the settings folder. On Linux, what's in its `data` folder
  goes to `~/.local/share/<launcher>`.
- **Going back to Stable** keeps the version you have until a newer stable one is out.
  To go back sooner, install the stable version yourself and put your copy back.
- **The Arch package** has no channels, since it doesn't update itself.

### Disk space

Lists your installed games, the biggest first, with when you last played each.

**Leftovers** are first installs that never finished, and folders of games that
aren't in your library. Only the places where the launcher itself puts games are
looked through. Tick what you don't need and choose **Delete selected**: nothing goes
before you confirm the list. Saves or mods in those folders go too.

### Your data

**Save to a file** writes your settings, added registries, favourites, collections,
play time, presets, mod profiles, and your own names, notes and pictures of games to
one file. **Import** adds them on another
computer. Importing the same file twice counts nothing twice.

The mods each game uses go in as a [mod profile](mods.md#mod-profiles) with the
day's date, with their settings. After the import, install the game and **Use** that
profile: nothing turns on by itself. Of mods you added yourself only the names and
web addresses are kept, not the files.

Not in the file: games, saves, folders, sign-ins, launch arguments and environment
variables, and registries added from a file. The import lists the registries it would
add: only go on if you trust them.

### Steam, Torrents and Web downloads

Each shows only when something you added uses it, and each has its own
**Download speed limit**.

| Setting | Default | What it does |
| --- | --- | --- |
| **Steam download speed** | Normal | **High** for a fast connection and drive, **Low** to leave room for others |
| **Share while downloading** | On | Sends pieces to other people while a torrent downloads |
| **Seed after downloading** | Off | Goes on sharing finished torrents until **Seed until** is reached |
| **Upload speed limit** | None | The most that torrents send |
| **Find peers through DHT** | On | Turn it off if your network blocks it |
| **Listening port**, **Open the port on the router (UPnP)** | Any, Off | Can help others reach you |

Most torrent settings apply the next time the torrent client starts.

## Downloads

The Downloads page has three tabs:

- **Queue:** what's downloading, with **Pause**, **Resume**, **Cancel** and
  **Retry**. Below it:
  - **Last 2 minutes:** charts of the launcher's own traffic and file activity.
  - **Seeding:** the torrents you're sharing.
  - **Drives:** free space, and how much the queue still needs.
  - **When everything is done:** put the computer to sleep or shut it down,
    once. You get a minute to cancel. It doesn't happen while a game is running
    or after a failed download.
- **Updates:** installed games that have one. **What's new** says what changed, when
  the registry does.
- **History:** the last 50 downloads, how much each brought and how it ended, with
  the reason when it failed.

When downloads run is set in [Launcher settings](#launcher-settings), which **Open
settings** opens.

The launcher's icon in the taskbar shows how far the downloads are, and turns red when
one failed. With **Keep running in the background** on, the tray icon's menu starts your
last five games, and pauses and resumes the downloads.
