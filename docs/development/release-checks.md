# Before a release

What the automatic checks can't cover. Try it with an installed build, not
`yarn tauri dev`, and tick it off for each release.

- [Decide once](#decide-once)
- [Every release](#every-release)
- [Windows](#windows)
- [Linux](#linux)

## Decide once

- [ ] **A certificate for Windows.** Without one, Windows warns about an unknown
  publisher. See [Signing for Windows](releasing.md#signing-for-windows).
- [ ] **The key for updates** is in the repository, and kept somewhere safe too.
  See [Publishing](releasing.md#publishing).

## Every release

- [ ] Install over the previous version: games, settings and sign-ins are still there.
- [ ] Once it's published, the previous version updates itself to it.
- [ ] Install a game, close the launcher during the download: it asks first. Opened
  again, it goes on.
- [ ] Turn the network off and on during a download: it waits, then goes on.
- [ ] Pick **sleep** or **shut down** after downloads: a countdown can still stop it.
- [ ] Sign in to Steam and out again.
- [ ] Turn mods on and off, and launch with them.
- [ ] A game that ends with an error shows its message. Try **Show log**, **Verify
  files** and **Launch without mods**.
- [ ] Add a game from the computer, launch it, and remove it: its files stay.
- [ ] With **Game updates** on **Download them**, an update downloads by itself, and
  not while a game runs.
- [ ] **Browse mods** on each site: sort, pick a category, open a mod and add it.
- [ ] **Save report data**, and look through the file for anything private.

## Windows

- [ ] Launch a few games: one with a window, one that is a `.bat` or a console
  program (it starts through `cmd`), and one that asks for administrator rights.
- [ ] Each reads as running, counts its play time and reads as closed afterwards.
- [ ] Install Eden, Kyty and Xenia from the app, and start a game in each.

## Linux

- [ ] It installs and starts from the `.deb`, the `.rpm`, the `.AppImage` and the
  Arch package.
- [ ] Steam sign-ins are kept in the keyring (**Saved sign-in** says so).
- [ ] A Windows game starts through Proton, and one through umu-launcher.
- [ ] Save backups find a game's saves inside its Proton prefix.
- [ ] Steam installed from Flatpak is found, with its Proton builds.
- [ ] A Linux game starts with and without the Steam Linux Runtime.
