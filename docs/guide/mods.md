# Mods

Open a version's **Settings → Mods**. Mods belong to one version, so you can keep
one copy of a game clean and another one modded.

**Nothing changes until you press Apply changes.** **Discard** drops what you
picked.

## Turning mods on and off

Use the switches, then apply. The launcher takes care of the rest:

- A mod that **needs another** turns that one on too. Turn the other off, and
  both go off.
- A mod that **can't be used with** another stays blocked until you turn that one
  off. Its tile says which.
- In a group where only one can be on, picking another swaps them. If the group
  is **Required**, the game needs one of them to run.

Click a mod for its details: what it needs, its **Settings**, its **Versions** and
its **Files**. Settings you haven't touched leave the game's own values alone, and
**Reset** goes back to that.

**After you turn a mod off,** its files are removed and the files it changed are
put back. The launcher lists any that stay, for example because they changed
since. If the game still acts oddly, run
[**Verify files**](installing.md#repairing-a-game).

## When a mod causes trouble

1. Open the **...** menu over the mods, press **Turn off all mods** and apply.
2. Start the game. If it works, a mod was the cause.
3. Press **Back as before**, then turn them off one at a time.

## Load order

When two mods bring the same file, only one can win. **Load order**, in the **...**
menu over the mods, lists them, and **the lower one wins**. Move them with the arrows, or press **Default
order** to go back to the registry's.

## Mod profiles

A profile remembers which mods are on, with their versions, settings and order.
**Mod profiles** is in the **...** menu too.

- **Save the current mods** under a name, and **Use** it later on any version of
  the game.
- **Share** it as a file, or as a code to paste in a chat.
- **Import** someone else's, or drop its file on the page. It's only added to your
  list: nothing turns on until you use it and apply.

## Adding your own mods

Press **Add mod** over the mods, or drop an archive on the page. You can add
a file, a folder, an archive (zip, 7z or RAR) or an `https://` address.

**Example:** a BepInEx plugin you downloaded as `CoolPlugin.zip`:

| Field | Value |
| --- | --- |
| What to add | Archive |
| Into the folder | `BepInEx/plugins` |
| Leave out the archive's top folder | On, if everything in the zip is inside one folder |

The launcher keeps a copy, so you can delete the original. Some launchers don't
offer custom mods.

## Mods from Thunderstore and other sites

For some games, **Add mod** also offers **Browse mods**. Search, press **Add**, then
apply. Anything the mod needs is added too.

Sort the list by popularity or date, or pick a category. Click a mod to read its
description, see its size and versions, and what else it would add.

- When a newer version is out, **Update** shows next to the mod. Pick **Updates** in
  the list next to the search to see only those.
- Settings a mod came with are yours once they are there: updating or removing the
  mod leaves them.
- Turning off a mod that others need doesn't turn those off.

Nexus Mods and CurseForge don't let other programs download freely. Download from
their site, then [add the file yourself](#adding-your-own-mods).
