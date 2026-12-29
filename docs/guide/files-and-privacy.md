# Files and privacy

## Where things are

`<launcher>` is the launcher's name, such as `LaunchLeg`.

| What | Windows | Linux |
| --- | --- | --- |
| Games (default) | `%USERPROFILE%\Games\<launcher>` | `~/Games/<launcher>` |
| **Settings folder** | `%APPDATA%\<launcher>` | `~/.config/<launcher>` and `~/.local/share/<launcher>` |
| Caches | `%LOCALAPPDATA%\<launcher>\Data` | `~/.local/share/<launcher>/Data` |
| List of Steam accounts | `%USERPROFILE%\.launchleg` | `~/.launchleg` |

Other launchers made from this one may use a shorter name for the games folder.
The last folder is named after the launcher's link word, such as `.launchleg`.

Inside the settings folder:

| Item | What it is |
| --- | --- |
| `library/` | Which games are installed, their settings, and the pictures and notes you gave them |
| `registries/` | A copy of each registry, so your games show offline |
| `saves/` | Save backups |
| `backups/` | Copies of your settings and library, made before a [nightly version](settings.md#nightly-versions) |
| `download-history.json` | The last downloads, for the **History** tab |
| `cloud-sync.json` | What was last synced with your [cloud](cloud.md) |
| `new-games.json` | What the registries listed last, to mark what is new |
| `logs/` | Game logs, and `launcher.log` |
| `theme.css` | Your custom theme |

**Uninstalling the launcher** leaves your games. On Windows, tick **Delete app
data** to remove the settings too. Sign out of Steam first: the uninstaller
doesn't remove your sign-in.

## Who sees what

LaunchLeg needs no account, and your library and play time never leave your
computer unless you connect a cloud. Some things do involve others:

- **A [cloud](cloud.md)** you connect gets your saves, settings, registries, play time
  and this computer's name. Whoever runs the server can read them.
- **Registries and download servers** see your IP address and what you download,
  as any website does. Files from GitHub Actions builds come through
  [nightly.link](https://nightly.link).
- **Mod sites**, such as Thunderstore, see your IP address and what you look for
  when you browse their mods, and which of theirs you have when the launcher looks
  for updates.
- **Torrents** show your IP address to everyone sharing the same torrent. You
  share pieces while downloading unless you turn off **Share while downloading**.
- **Discord activity** shows the game you're playing on your profile.

### Steam sign-ins

They're kept in your system's password store: Credential Manager on Windows, or
the keyring on Linux. Where neither can be used, they're saved as plain text in
the Steam accounts folder above. **Saved sign-in** in **Launcher settings →
Downloads → Steam** says which it is. **Sign out** removes them.

### Cloud connection

It is kept in the same password store, or in a file only you can read where there is
none. **Disconnect** removes it.

### Report data

**Save report data** in **Launcher settings → Advanced** makes a file for you to send when you
[report a problem](troubleshooting.md#reporting-a-problem). The launcher itself
sends it nowhere.

- **Left out:** your user name, Steam accounts, computer name, email addresses,
  passwords and tokens, the values of launch arguments and variables you added, and
  registries' full addresses. The first ones work by patterns, so look through the
  file before you post it in public.
- **Logs shown in the launcher** are cleaned the same way. The files in the `logs`
  folder are not.

### Error reports

Some launchers send their own errors and crashes to their developers. Those have
a **Send error reports** switch in **Launcher settings**, on by default. If you
don't see the switch, nothing is sent. LaunchLeg's own build sends none.

- **A report holds** the error, where in the code it happened, what the launcher
  did just before, its version, and your system.
- **Removed first:** your user name, Steam accounts, computer name, email
  addresses, passwords and tokens. This works by patterns, so something unusual
  can slip through.
- **After a crash,** a copy of part of the launcher's memory goes along. It can't
  be cleaned the same way, so it may hold a path, a name or, rarely, a sign-in.
