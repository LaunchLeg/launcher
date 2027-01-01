# Cloud

Keep your saves and settings the same on several computers, through a **LaunchLeg
Cloud** server. Nobody runs one for everybody: set up your own, or ask a friend who has
one for an invitation. [How to set one up](https://github.com/LaunchLeg/cloud#readme) is
described with the server.

## Connecting

1. Open the invitation link you got and choose a username.
2. In **Launcher settings → General → Cloud**, enter the server's address and choose
   **Connect**. It has to start with `https://`.
3. Your browser opens. Check the name of your computer and choose **Connect** there. It
   brings you back to the launcher. If it doesn't, copy the code from the page into
   **Code from the browser**.

Some launchers made from this one have a server of their own. There **Sign in** takes the
place of the address.

On another computer, enter the same address and choose **Connect**. Its browser asks
you to sign in, in one of these ways:

- **A password or another account**, such as Discord, if the server has them. Add one
  first in the panel, under **Account**.
- **A code:** on a computer where you are signed in, choose **Open panel** in the launcher,
  then **Get a code** under **Devices**. It works once, for 5 minutes.
- **A sign-in link** from the server's owner, if you can't sign in any other way.

## Saves

While a cloud is connected, games are backed up each time you stop playing, unless you
turn off **Back up after playing** for a game. New backups are sent on their own, and
those made while you were offline go the next time.

When another computer left newer saves, **Launch** asks whether to restore them or play
with the ones here. Restoring backs up the ones here first. Without a connection the
game just starts.

A game's **Saves** settings also list the backups that are **Only in the cloud**.
**Download** brings one here, to restore like any other. Deleting a backup here leaves
the one in the cloud: delete that in the panel. The server keeps a number of the newest
backups of each version of a game, and never removes locked ones to make room.

## Settings and library

These are the same everywhere: launcher settings, registries, favourites, collections,
play time, mod profiles, and your own names and notes of games. When two computers
changed the same thing, the one that syncs last wins. Play time is added up.

Some settings count once the launcher restarted: it shows a button then.

**A new registry is never added on its own.** It waits under **Registries from your
other computers** until you add it, since registries decide what the launcher downloads
and runs. Only add one you trust.

**Library** in the panel shows all of this and its earlier versions. Go back to one there
if a collection or a setting got lost: play time stays, and your computers take the rest
in the next time they sync.

Left out: installed games, folders, start presets, launch arguments and environment
variables, your own covers, Steam accounts, and registries added from a file.

## Stopping

**Disconnect** signs this computer out. What is here and on the server stays. If you
lose a computer, open the panel elsewhere and disconnect it under **Devices**. You can
delete your account and everything in it under **Account**.

Turn off **Save backups** or **Settings and library** to sync only the other.

## Who can read it

Data travels encrypted, but is **not encrypted on the server**: whoever runs it can read
your saves and settings, and sign in as you. Only join a server of someone you trust.
