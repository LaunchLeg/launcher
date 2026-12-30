# Getting started

From an empty launcher to a running game. This guide is written for LaunchLeg.
Other launchers built from the same code work the same way, with another name
and look. Some come with their own games and skip the registry step.

## Words you'll see

| Word | Meaning |
| --- | --- |
| **Registry** | A list of games someone publishes. Its games appear in your launcher once you add it. |
| **Version** or **instance** | One version of a game, in its own folder. You can have several at once. |
| **Mod** | An optional extra for a game. You turn it on or off for each version. |
| **Tool** | A program some games open in, such as an emulator. |

## 1. Add a registry

On its first start the launcher shows one window with its language, the folder for your
games and a button to add a registry. You can skip any of it and set it later.

There are two other ways to add one:

- **From a link.** Registries often have an "add to launcher" link on their
  website. The launcher shows you the registry and asks before adding it.
- **By hand.** Press **Add registry** on the empty game list, or later in
  **Settings → Registries**. Paste the registry's address, or the path of
  its file on your computer, and press Enter. **Choose a JSON file** picks a file
  instead. You can also drop the file on the launcher's window.

> **Only add registries you trust.** A registry decides what gets downloaded to
> your computer, and it can ask to run scripts and programs. The launcher always
> asks before running one.

An address that starts with `http://` instead of `https://` works, but the
launcher warns you: others on the network could change what it lists.

If there's no **Add registry** button, your launcher only offers its own games.

## 2. Install a game

1. Pick a game, then a version from the sidebar.
2. Press **Install**. A window shows the folder, the size and your free space.
3. Press **Download** there to confirm.

Some games need more from you. The launcher asks when it's time:

- **Steam games** may need you to [sign in](installing.md#signing-in-to-steam)
  with an account that owns the game.
- **File hosts** open in a window where you click their download button.

[Installing and updating](installing.md) explains everything in that window.

## 3. Play

Press **Launch**. To close a game from the launcher, press and hold **Hold to
stop** until it fills up.

## Where to go next

- Add [mods](mods.md) to your game.
- Put a [shortcut](playing.md#shortcuts) on your desktop.
- On Linux, read about [Proton](linux.md) first.
- Something went wrong? See [Troubleshooting](troubleshooting.md).

## Looking after your registries

Everything is in **Launcher settings → Registries**:

- **Refresh now** fetches the newest lists. The launcher also does this when it
  starts and every few minutes; **Refresh registries** changes how often.
- **Remove registry** hides its games from the launcher. The files stay on your
  drive, so uninstall the games first if you want the space back. Add the
  registry again and they return, still installed.

**If two registries offer the same game,** it shows once in your list. Its page
lets you switch between them. Each registry's copy has its own versions, mods
and folder.
