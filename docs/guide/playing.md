# Playing

- [Starting and stopping](#starting-and-stopping)
- [Adding a game from your computer](#adding-a-game-from-your-computer)
- [Search everything](#search-everything)
- [Launch options](#launch-options)
- [Shortcuts](#shortcuts)
- [Links](#links)
- [Favourites and collections](#favourites-and-collections)
- [Your own name, pictures and note](#your-own-name-pictures-and-note)
- [Several games at once](#several-games-at-once)
- [What's new](#whats-new)
- [Save backups](#save-backups)
- [Games that open in a tool](#games-that-open-in-a-tool)
- [Using a controller](#using-a-controller)
- [Full screen](#full-screen)

## Starting and stopping

**Launch** starts the game. From the library you stay where you are, and the game's
page opens only when it has something to ask or the game can't start. **Hold to stop** ends it: hold the button until it
fills up, so you can't close a game by accident. The launcher notices a running
game even if you started it some other way.

While a game runs you can't verify, move or uninstall it, or change its mods.

**Play time** is counted for each version while the launcher is open. It stays on
your computer, and survives uninstalling.

Click the **Activity** card on the game's page to see the last 30 days. **Play history**, in
the library's **⋯** menu, shows them for all your games. Days are counted since the launcher has this
page, so older time is only in the total.

## Adding a game from your computer

A game no registry has can still be in your library. Press **+** at the top of the
library, pick the file that starts it, and give it a name and, if you like, a cover
and launch arguments. On Windows the file is an `.exe`, `.bat` or `.cmd`.

It works like any other game: play time, save backups, shortcuts, collections and
launch options. It just has no updates, mods or **Verify files**. Change its file,
name or cover in **Settings → Instance → Game details**.

**Remove from library** only takes it off the list. The launcher never changes,
moves or deletes its files.

Launchers made for one set of games may not offer this.

## Search everything

**Ctrl K**, or the magnifier at the top of the sidebar, opens one search for the
whole launcher. Type a few letters and press **Enter** to launch a game, open its
page, folder or settings, pause downloads, or go to a setting.

## The cards on a game's page

Under the game's name, cards show your **Activity**, the **Mods** that are on, your
last **Saves** backup, the game's **News** and **Screenshots**, and what it takes
**On disk**. A card shows only for a game it has something to say about. Scroll down
for the ones that don't fit: the game's name and **Launch** stay at the top. Cards
stretch over the space that others leave free.

**Customize cards**, in the **More** menu at the top right of the page, lets you
arrange them. Drag a card
to move it, drag its edge or corner to resize it, or hide it with the cross. The
layout is the same for every game, and **Reset layout** brings back the original.

## Launch options

Set these in a game's **Settings**: under **Instance** for one version, or under
**App** for all of them.

| Option | Example | Use it for |
| --- | --- | --- |
| **Launch arguments** | `-windowed -novid` | Options the game understands |
| **Environment variables** | `DXVK_HUD=fps` | Options for the game or for Proton |
| **Presets** | "Windowed", "Safe mode" | Ready-made sets of both. Save your own with **Save these as a preset**. |

A game with presets also has a button for them next to **Launch**. Point at it to see
the ones in use; a pick there counts from the next launch. For a game an emulator opens, it
also has the emulator's presets. Those count for every game the emulator opens.

**What the game starts with** shows the final list, and where each part comes
from.

If the launcher picked the wrong program to start, change **File to start**. It
only appears when the registry doesn't name the file.

## Shortcuts

Add one while installing, or later in **Settings → Instance → Shortcuts**. It
opens the launcher and starts that version right away.

**Steam library** adds the game to Steam with its pictures, for Big Picture or a
Steam Deck. It goes to the account that last signed in, and shows up once you
restart Steam. The launcher must not be running already if you want Steam to count
the time or show its overlay.

## Links

`launchleg://` links open the launcher from a website, a chat or a shortcut.
Other launchers have their own word in place of `launchleg`.

| Link | What it does |
| --- | --- |
| `launchleg://apps/<game>` | Opens a game |
| `launchleg://apps/<game>/instances/<version>` | Opens a version |
| `launchleg://apps/<game>/instances/<version>/mods` | Opens its mods |
| `launchleg://apps/<game>/instances/<version>/launch` | Starts it |
| `launchleg://apps/<game>/instances/<version>/launch?args=<arguments>` | Starts it with extra arguments |
| `launchleg://apps/<game>?registry=<address>` | Opens a game, or offers to add its registry if you don't have it. Works for a version too. |
| `launchleg://registries/add?url=<address>` | Offers to add a registry |

For example, this joins a server in a game that takes `-connect`:

```text
launchleg://apps/example.mygame/instances/1.0/launch?args=-connect%20play.example.com:7777
```

Links with arguments, and links that add a registry, always ask first. Arguments
may hold only letters, digits, spaces and `+ - _ . , : / = @`, and no addresses of
folders on other computers (`//server/folder`).

### Share a game

Right-click a game and choose **Share...** to copy a link to it. The link opens a
web page, which opens the launcher or offers to download it. It also holds the
address of the game's registry, so it works for friends who don't have that
registry: the launcher shows it and asks before adding it. Nothing installs by
itself.

- If the registry is a file on your computer or isn't at an `https://` address, the
  link only works for people who already have it.
- An address with a key in it, like `?token=...`, is shared with the link. The
  launcher warns you.
- Games you added from your computer can't be shared.

## Favourites and collections

Press the star on a game to make it a **favourite**: favourites come first in the
library and the sidebar.

**Collections** are your own lists. Press **New collection** (**+** once you have one)
next to the library's filters, then right-click a game and choose **Collections...**.
With more than three, you pick one from a list. The **⋯** next to an open collection
renames or deletes it; its games stay.

Next to them, **Installed** and **Updates** show only those games. The library
remembers the filter and the order you picked. Sort by **Size on disk** to see what
takes the most space.

A game you have installed stays in the library when its registry stops listing it,
under **Without a registry**. You can still start it, open its folder or uninstall
it, but it gets no updates.

When the registry still lists the game but not the version you have, the game's page
says that this version is no longer listed. You can play, move and uninstall it as
before. **Update to ...** installs a listed version over it in the same folder: it
asks first, leaves your saves and the `user` folder alone, and puts your version back
when the download fails before any file was replaced. **Newer version available**
shows on games whose installed version isn't the first one the registry lists;
nothing updates by itself.

## Your own name, pictures and note

Press **Change** under **Look and note** in the game's settings to give it your own
name, cover and background, and a short note that shows on its page. They stay when the registry
changes, and only you see them: shortcuts and Discord use the game's own name. The
note is saved as plain text, so don't keep passwords in it. For a game you added
yourself, change the name and cover where you [added it](#adding-a-game-from-your-computer).

## Several games at once

Hold Ctrl and click games in the library, or right-click one and choose **Select**;
then a click is enough. The bar at the bottom can update, verify, move or uninstall
them, or put them into collections. Uninstalling first lists the folders and how much
space they free. Games that are running or in the queue are left out. Press Esc to
clear the selection.

## What's new

When a game in your library has news, the library gets a **News** tab with all of it,
the newest first. The number is how much you haven't seen.

In **Browse**, games and versions that appeared since you last looked are marked
**New** and **New version**, and the **New** filter shows only them. The mark goes
when you open the game, or with **Mark all as seen**. A registry you just added marks
nothing. Point at a game to see its tags, its size when the registry gives it, and
whether it has mods.

## Save backups

In **Settings → Instance → Saves**. If the registry doesn't say where the saves
are, pick the **Save folder** yourself: a folder with only that game's saves.
**Find folder** looks through the usual places on this computer for folders named
after the game. Open one to check it before you press **Use**.

If the folder holds more than saves, turn on **Back up only some files** and check the
ones you want. A checked folder takes everything in it. For a game that makes a new file
with each save, type a name under **Also files named**, such as `*.sav`: it's looked for
in the folders inside, too. Restoring leaves the other files as they are. On several
computers, choose the same files on each.

| Setting | What it does |
| --- | --- |
| **Back up saves** | Makes a backup now |
| **Back up before changes** | Makes one before updating, verifying or uninstalling. On by default. |
| **Back up after playing** | Makes one whenever the game closes |
| **Backups to keep** | How many stay for each version. 10 by default. |

The pencil next to a backup gives it a name, such as "Before the last boss". The
padlock locks it: a locked backup stays until you delete it yourself, and doesn't
count towards **Backups to keep**.

To go back, close the game and press **Restore** next to a backup. Your current
saves are backed up first, so you can undo it. If the game also uses Steam Cloud,
Steam may bring the newer saves back.

**Keeping them elsewhere:** pick a **Backups folder** in **Launcher settings →
Advanced → Saves**. The backups you have move there. In a folder that a program such as
OneDrive, Dropbox or Syncthing syncs, they are safe if this computer breaks, and
another computer with the same folder set can restore them. The launcher never
restores a backup by itself.

**Playing on several computers:** set the same synced **Backups folder** on each, and
turn on **Back up after playing** for the game. When another computer left newer saves
there, **Launch** asks whether to restore them or play with the ones here. If the
folder can't be read, or takes over 10 seconds, the game starts without asking.
A [cloud](cloud.md) does the same without a synced folder.

Each backup keeps the name of the computer it was made on, to tell them apart.

**Several Steam accounts:** some games keep their files apart for each account. The
launcher backs up those of the account Steam signed in to last. When there are
backups of several accounts, each says whose it is. Those of another account aren't
offered as newer saves and don't count towards **Backups to keep**. Restoring one
puts it in place of the saves of the account in use, and asks first.

## Games that open in a tool

Console games open in a **tool**, usually an emulator. It installs once and is
shared by all its games.

- If the tool is missing, installing or launching the game offers to get it.
- With several tools for one system, choose in **Settings → Instance → Tool**.
- Options such as Proton are set on the tool, not on each game.
- Games go into the tool's own **Games** folder, because most tools only look for
  updates and DLC there. To use another drive, change **Games folder** in the
  tool's **Settings → App**.
- Uninstalling the tool keeps its games.

## Using a controller

| Control | What it does |
| --- | --- |
| D-pad or left stick | Move around |
| A (cross) | Press. Keep holding for **Hold to stop**. |
| B (circle) | Back, or close |
| Y (triangle) or Menu | Open a game's menu |
| LB and RB | Previous and next page or tab |
| Right stick | Scroll |

On a **Steam Deck**, add the launcher to Steam as a non-Steam game with a gamepad
layout. Typing needs a keyboard, such as Steam's on-screen one. To turn this off,
use **Controller navigation** in **Launcher settings**.

## Full screen

**Full screen** in the library's **⋯** menu, or F11, opens a view made for a TV:
large covers, and a game's page with one main button. You can start, stop and download
games there; everything else is in the window.

**More games** are the ones you can download. A game that several registries have is
one cover. The button next to **Install** or **Launch** lists every version of the
game, by registry, to change to another one.

It works with a controller, a keyboard or a mouse. The bottom of the screen shows the
buttons of the controller or the keyboard, whichever you used last, and of both until
you use one:

| Controller | Keyboard | What it does |
| --- | --- | --- |
| D-pad or left stick | Arrows | Move |
| A | Enter | Open or select |
| B | Esc | Go back, and from the list leave full screen |
| LB and RB | Q and E | Switch between **Library** and **More games** |
| Y | M | Full screen settings |
| | / | Search |

These are the Xbox names. The view shows the ones of the controller you connect, or
of the one you pick in its settings, where you can also change the size of the covers
and the order of the library, and have the launcher open in full screen. The same
settings are in **Launcher settings**.
