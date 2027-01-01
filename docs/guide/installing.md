# Installing and updating

- [The install window](#the-install-window)
- [While it downloads](#while-it-downloads)
- [Signing in to Steam](#signing-in-to-steam)
- [Using files you already have](#using-files-you-already-have)
- [Updates](#updates)
- [Repairing a game](#repairing-a-game)
- [Scripts and programs](#scripts-and-programs)
- [Moving a game](#moving-a-game)
- [Uninstalling](#uninstalling)

## The install window

Pressing **Install** on a version opens **Installation details**. You only see
the parts that apply to your game.

| Part | What it means |
| --- | --- |
| **Available in ... registries** | Several of your registries have this game. Pick one. |
| **Platform** | On Linux: the native Linux files, or the Windows files through Proton. |
| **A choice**, such as "Download source" | The same files from different places, such as Steam or a torrent. The registry names it. |
| **Install folder** | Where the game goes. By default `Games/<launcher>/<game>/<version>` in your home folder. |
| **Sizes and free space** | A size with a **+** can turn out bigger, for example because an archive still has to be unpacked. |
| **Updates, DLC, a required mod** | Extras to install along with the game. |
| **The tool** | The program the game opens in, if you don't have it yet. |
| **Add shortcuts** | On the desktop, in the Start or applications menu, and in your Steam library. Only the menu is on at first; the launcher remembers what you pick. |

**Download** stays grey when there isn't enough free space. You can't install
straight into a drive's root such as `C:\`: pick a folder inside it.

## While it downloads

Downloads go through a queue, one after another. The game's page shows how its
own is going, and **Downloads** in the sidebar shows all of them.

| You want to... | Do this |
| --- | --- |
| Take a break | **Pause**, then **Resume**. Other games in the queue go on meanwhile. |
| Stop it | **Cancel download**. Finished files stay, so starting again is quicker. On a first install you can tick **Also delete the files downloaded so far**. |
| Try a failed one again | **Retry**. Files that already arrived aren't downloaded again. |
| Change the order | The arrows on the Downloads page, or right-click a game. |
| Download at night | **Download only between** in **Launcher settings**. On the Downloads page, **When everything is done** can turn the computer off at the end. |
| Play while something downloads | **While a game is running** in **Launcher settings**: limit the speed, or pause. |

**"Waiting for you"** means a download site opened in a window: confirm that
you're human, or click its download button. The launcher never does that for
you. All the windows a game needs open one after another at the start, so you
can walk away after that. Closing one cancels its download.

**"Checking"** means the launcher reads the files back to make sure they're
right. For a big game this takes a while.

**If your connection drops,** the launcher tries again by itself, up to three
times. Without any network it waits, and goes on once the network is back. **If
you close the launcher,** the queue comes back paused the next time; turn on
**Continue downloads at startup** to have it carry on. To let downloads run with
the window closed, turn on
[**Keep running in the background**](settings.md#launcher-settings).

## Signing in to Steam

Some games come straight from Steam. If a download needs an account, the
launcher asks for one that **owns the game**. Free downloads need none.

| Way | How |
| --- | --- |
| **QR code** | Scan it with the Steam mobile app. |
| **Password** | Your username and password, then Steam Guard. |
| **Sign in automatically** | Uses the account signed in to the Steam app on this computer. |

The sign-in is only used to download game files, and is
[kept on your computer](files-and-privacy.md#steam-sign-ins). Sign in or out any
time in **Launcher settings → Downloads → Steam**.

## Using files you already have

**Steam has the game installed.** The install window says **Found in Steam**.
Press **Copy from Steam** to copy those files and download only what differs.
Steam's own copy isn't touched.

**You have a copy of the folder.** Open the version's **Settings → Instance** and
use **Import existing installation**. The launcher checks the files and fetches
whatever is missing or damaged.

## Updates

When a version you have gets new files, its page shows **Update available**.
**Downloads → Updates** lists every game with an update, and **Update all** gets them
together, except for the ones you're playing.

**Game updates**, in **Launcher settings**, says what happens when one is out. A game's
own **Settings → Instance → Updates** can say otherwise.

| Choice | What it does |
| --- | --- |
| **Only tell me** (default) | Shows the update. **Launch** starts the game as it is, and **Update and launch**, in the arrow next to it, updates first. |
| **Download them** | Updates games by itself, never while you play one. **Launch** updates first too. |
| **Never** | Doesn't show updates or download them |

Mods always wait for you, and so do files from download pages that need a click.

The exception is a mod that checks its files **before every launch**, such as an
anti-cheat. The launcher asks before it first runs one the registry added to a
game you already have. Unless you picked **Download them**, it asks again when the
mod or its files change. **Launch without them** turns new ones off and leaves
changed ones as they are.

Many games don't update in place. A new version appears next to your old one in
the sidebar instead, and yours stays as it is.

## Repairing a game

**Settings → Instance → Verify files** compares your files with the registry and
downloads what is missing or damaged. Use it after a crash, a full drive, or when
a game starts acting up. Files the registry doesn't list, such as your saves,
are left alone.

## Scripts and programs

Some games run a script or an installer as part of their setup. These can do
anything your account can, so nothing runs without your yes:

- A **script** is shown in full before it first runs, and again whenever it
  changes. **Don't run** stops the install. The launcher can't show what other
  files the script opens or runs.
- A **program** (Windows only) is asked about every time, since the launcher
  can't show what it does. It opens in its own window. Finish there and the
  launcher goes on.

If you don't trust the registry, say no.

## Moving a game

- **One game:** pick another **Install folder** in **Settings → Instance**, then
  **Move them there**. If you already moved the files yourself, choose **Only
  change the folder**.
- **Several games:** **Launcher settings → Downloads → Move installed games**.

Saves and mods inside the folder go along, and shortcuts keep working. The old
folder is deleted only once everything has arrived, so stopping halfway leaves
the game where it was.

## Uninstalling

Right-click the game and choose **Uninstall...**, or press **Uninstall** in
**Settings → Instance**. This deletes the version's folder **with everything in it**,
and its shortcuts. Your other versions, your play time and your
[save backups](playing.md#save-backups) stay.

The launcher refuses to delete a drive's root, your home folder or its own
folders, and asks again when the folder doesn't seem to hold the game.
