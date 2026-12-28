# Troubleshooting

Find your message or problem below. For Proton, runtimes and prefixes, see
[Linux problems](linux.md#problems).

- [A download fails or hangs](#a-download-fails-or-hangs)
- [Steam sign-in](#steam-sign-in)
- [The game doesn't start](#the-game-doesnt-start)
- [Registries](#registries)
- [Mods, scripts and programs](#mods-scripts-and-programs)
- [Moving and uninstalling](#moving-and-uninstalling)
- [Settings and library](#settings-and-library)
- [Reporting a problem](#reporting-a-problem)

## A download fails or hangs

**Stuck at 100%?** It's reading the files back to check them. Big games on a hard
disk take a while. Let it finish.

**Download is greyed out?** There isn't enough free space, or the launcher is
still working out the size.

| Message | What to do |
| --- | --- |
| "Games can't be installed in the root of a drive" | Pick a folder inside the drive, such as `D:\Games` |
| "Could not connect to Steam" | Check your connection and your firewall |
| "No Steam download servers are currently available" | Steam is having trouble. Try again in a few minutes. |
| "The downloaded file does not match its checksum" | Try again. If it keeps happening, tell the registry's authors. |
| "The server did not send the file" | The address is down or has moved. Try later, or tell the registry's authors. |
| "The downloaded archive could not be unpacked" | It arrived damaged. Download it again. |
| "The downloaded file couldn't be saved" | The drive is full, the folder is read-only, or an antivirus holds the file |
| "This download tried to save a file outside the install folder" | The launcher blocked something unsafe. Tell the registry's authors. |
| "The torrent's file list could not be fetched" | Nobody shares the torrent right now. Try later. |
| "This torrent is already being downloaded for another installation" | Wait for the other one to finish |
| "The launcher's torrent client could not be started" | Allow the launcher in your firewall or antivirus, then restart it |

## Steam sign-in

| Message | What to do |
| --- | --- |
| "This Steam account doesn't own ..." | Use an account that owns the game. Free games must be in its library too. |
| "The username or password is incorrect" | Use your username, not your display name |
| "The provided Steam Guard code is invalid" | Enter the newest code, or confirm in the Steam app |
| "Too many requests" | Steam limits attempts. Wait a while. |
| "QR code expired" | Go **Back** and ask for a new one |
| "Couldn't read the sign-in from the Steam app" | Use the QR code or your password instead |
| "No Steam accounts were found on this computer" | Sign in to the Steam app first, or use another way |
| "Your Steam session has expired" | Sign in again |
| "The saved sign-in is in your system's keychain, which couldn't be opened" | Unlock your keyring and try again. If it's gone for good, sign out and in. |
| "You're signed out, but the saved sign-in couldn't be removed" | Unlock your keyring, then sign in and out again |

## The game doesn't start

If a game ends with an error, a message says why, and names the mods that changed
since the game last ran for at least a minute. Its buttons are the first things to
try:

1. **Show log**: its last lines often say what's wrong. On Windows it holds the
   error code, as most games print nothing there. Later you find it in the game's
   settings, under **Launch log**.
2. **Verify files** downloads what's missing or broken.
3. **Launch without mods** turns them off first. See
   [When a mod causes trouble](mods.md#when-a-mod-causes-trouble) for getting them
   back.

If that doesn't help:

1. Remove launch arguments and variables you added.
2. If there's a **File to start** setting, pick another file.
3. On Linux, see [Linux problems](linux.md#problems).

| Message | What to do |
| --- | --- |
| "... couldn't start: a Windows component it needs is missing" | Install the Microsoft Visual C++ Redistributable and DirectX, then verify the files |
| "This game is already running" | Close it, or use **Hold to stop** |
| "This instance was installed for another system" | Uninstall it and download it again on this computer |
| "This launcher doesn't ship ..., which the patch for this game needs" | Use the launcher this registry was made for |

## Registries

| Problem | What to do |
| --- | --- |
| The registry's address can't be read | Open it in a browser. It should show JSON text. The message says what was wrong with it. |
| "This registry is already added" | Press **Refresh now** to update it |
| An "add registry" link does nothing | Links need an `https://` address, and a launcher that takes other registries |
| A registry from a file shows an error | The file moved or has a mistake. Fix it and press **Refresh now**. |
| "Left out for a mistake in the registry" | One of its games has an error. The others work, and one you have installed stays as it was. Point at the message to see why, and tell the registry's author. |
| New games don't show up | Press **Refresh now** in **Launcher settings → Registries** |
| "This link points to ..., which none of your registries offer" | Add the registry that has the game |

## Mods, scripts and programs

| Message | What to do |
| --- | --- |
| "Some of the mod's files couldn't be removed, so it stays on" | Close the game and anything using its files, then apply again |
| "A file the registry patches isn't in the installation folder" | Run **Verify files** |
| "This registry uses a ... patch task, which this launcher can't run" | Update the launcher |
| "A script the registry runs failed" | Send the script window's output to the registry's authors |
| "... ended with an error or was closed early" | Try again, and finish the installer in its window |
| "The program needs administrator rights, which weren't given" | Try again and choose **Yes** when Windows asks |
| "The script changed after you agreed to run it" | Try again to read the new one |

## Moving and uninstalling

| Message | What to do |
| --- | --- |
| "The game is running" | Close it first |
| "This folder can't be deleted" | The game points at a folder that isn't only the game's, such as your home folder, Documents or Downloads. Set the right one, or delete the files yourself. |
| "The game isn't in ..." | Confirm only if everything in that folder can go |
| "Some files could not be deleted" | Close programs that use them, then try again |
| "... couldn't be moved and stays where it was" | Close programs that use the game's files, then move it again |
| "The folder ... already has files in it" | Pick an empty folder |
| "There isn't enough space there for ..." | Free some space, or pick another drive |
| "... was moved, but its old folder couldn't be deleted" | The game works from its new place. Delete the old folder yourself. |
| "...'s folder is being used by another task" | Wait until the move or delete is done |

## Settings and library

**A game shows as not installed, but it is.** Its library file got damaged,
perhaps in a crash. Use **Import existing installation** in **Settings →
Instance** and pick the game's folder. The launcher kept the damaged file as
`<name>.json.<date>.bak`.

**You have to sign in to Steam again after a crash.** The same happened to the
list of accounts. Sign in again. Without a system keyring, the
`tokens.json.<number>.bak` file still holds the old sign-in, so delete it
afterwards.

**The launcher can't update itself.** Try later, or install the new version over
the old one. Your games and settings stay.

## Reporting a problem

Problems with a **game's files, downloads or mods** go to the registry's authors.
Problems with the **launcher** go to its developers. Include:

- what you did, what you expected and what happened, with the exact message
- the game, its version and its registry
- the file from **Launcher settings → Advanced → Report a problem → Save report data**

That file is a zip with the logs, the launcher's and your system's versions, your
settings, registries, games with their mods, and the latest errors. You see the
list before you save it, and the launcher sends it nowhere. See
[what is left out](files-and-privacy.md#report-data).
