# Architecture

- [Two halves](#two-halves)
- [Where things are](#where-things-are)
- [Registries](#registries)
- [Downloads](#downloads)
- [Patches and kept files](#patches-and-kept-files)
- [Launching](#launching)
- [Running games](#running-games)
- [Tools](#tools)
- [Saves, moving and copying](#saves-moving-and-copying)
- [Cloud](#cloud)
- [Security](#security)

## Two halves

```text
┌─ Page: src/ ─────────────────┐            ┌─ Backend: src-tauri/ ────────┐
│ State: registries, library,  │  commands  │ Downloads, files, patches    │
│ the download queue           │ ─────────> │ Starting and watching games  │
│ Saves it as JSON files       │ <───────── │ Steam sign-in                │
│                              │  channels  │                              │
└──────────────────────────────┘            └──────────────────────────────┘
```

The **page** decides what should happen. The **backend** does what a web page
can't. The page calls it with `invokeCommand` (`src/lib/core/errors.ts`), and hears
about progress through channels.

## Where things are

### Page

| Path in `src/` | Contents |
| --- | --- |
| `app.tsx`, `pages/` | The routes, and the screens laid out like them |
| `components/` | `providers/` (shared state), `dialogs/`, `launch/`, `settings/`, `shell/`, `ui/` |
| `lib/` | Logic without UI, by subject: `core`, `system`, `settings`, `data`, `library`, `instance`, `download`, `tasks`, `mods`, `patches`, `launch`, `tools`, `cloud` |
| `schema/` | The formats of registries, the library and the queue, in Zod |
| `themes/`, `locales/` | Themes and translations |
| `test/` | Whole pages tested over a fake backend |

### Backend

| Path in `src-tauri/src/` | Contents |
| --- | --- |
| `lib.rs`, `error.rs` | The list of commands, and the error they return |
| `providers/` | Where files come from: `steam/`, `torrent/`, `page/`, `https`, `release` |
| `download/` | What all downloads share: progress, limits, sizes, checksums |
| `files/` | Safe paths, archives, file lists, kept files, moving, save backups |
| `patches/` | Patch tasks, and undoing them |
| `mods/` | Custom mods, and removing a mod's files |
| `launch/` | Starting, watching and uninstalling games. `compat/` has Proton, umu and runtimes. |
| `registry/` | Images kept for offline use |
| `cloud/` | The connected cloud: signing in, and its requests |
| `system/` | Folders, window, tray, Discord, shortcuts, links, error reports |

### Everything else

| Path | Contents |
| --- | --- |
| `scripts/` | Branding, the `yarn tauri` wrapper, registry tools |
| `public/` | The registry schema, and each brand's logo, registry and images |
| `branding/<brand>/` | Original artwork |

## Registries

`src/schema/registry.ts` and the files in `src/schema/registry/` define the format.
`public/registry.schema.json` is generated from them. What a schema can't say, such
as an id used twice, is in `checks.ts`.

The backend fetches a registry, the page checks it, and `src/lib/data/registry.ts`
keeps it in `registries/<id>/` in the config folder. Images are kept only for
installed games (`registryAssets.ts`).

## Downloads

1. `src/lib/tasks/steps.ts` turns a version's or mod's `tasks` into steps, with the
   player's choices filled in (`resolve.ts`).
2. The steps become a job in the queue: `src/lib/download/queue.ts`, a plain class
   that the UI reads through `components/providers/download.tsx`. Its parts are in
   `queue/`: which steps wait for which (`jobs.ts`), the player's kept files
   (`kept.ts`), and patches, moves and copies (`tasks.ts`).
3. `src/lib/download/index.ts` runs each step with the module for its source, which
   calls the backend.

Worth knowing when you change it:

- **Failed items** stay in the queue until the player retries or cancels. Use
  `isPending` to ask what is still to be done.
- **Pausing** stops the download with the reason `PAUSED`. Whatever should survive a
  pause but not a cancel checks `isPaused`.
- **What waits and why** is `holdOf`: paused, outside the download hours, during a
  game, or without a network. A download between two tries holds back only those
  from the same place (`origin.ts`) or into the same folder.
- **Nobody watching:** `components/download/unattended.tsx` tells the queue about the
  network and running games, keeps the computer awake, and turns it off at the end.
- **After a restart,** jobs are rebuilt from `downloads.json`, which holds what each
  was for and not its steps (`saved.ts`). A new kind of job needs a `record`.
- **Seeding:** a command that writes into an instance's folder must call
  `seed::stop_in` first.
- **Limits** from the settings are pushed to `src-tauri/src/download/settings.rs`.

**Updates** are looked for in `components/providers/updates.tsx`, only for games
whose registry or files changed.

## Patches and kept files

`src/lib/patches/run.ts` runs patches as items in the queue, and
`src-tauri/src/patches/` does the work. Between `begin_patch` and `end_patch`, tasks
report every file they change to `backup.rs`, which can put the originals back.

Kept files (`keep`) are put aside around every download, and skipped by later
patches and checksums: `src/lib/instance/keep.ts` and `files/keep.rs`. File lists
are matched only in Rust (`files/rules.rs`).

Scripts need the player's yes for each version of their content
(`components/providers/script.tsx`). Programs need it on every run.

## Launching

`src/lib/launch/instance.ts` brings updates and launch patches, then starts the
game. The instance page only calls it. `src-tauri/src/launch/start.rs` checks that
the file is in the instance's folder, builds the command (Proton, umu or a runtime
on Linux), starts it, and writes the log.

## Running games

One watcher finds running games: `src-tauri/src/launch/watch.rs`. The page's status,
play time, the hidden window and Discord all use it. If you add something that
reacts to games, `follow` it instead of scanning processes again.

## Tools

A registry's tools become apps with one instance (`toolApp` in
`src/lib/tools/core.ts`), so installing, updating and moving need no code of their
own.

`launchTarget` (`target.ts`) says which process belongs to a game that opens in a
tool: the tool's program with the game's file among its arguments. That's how two
games in one tool are told apart.

## Saves, moving and copying

- **Save backups** are made in `src-tauri/src/files/saves/`. New code that overwrites
  or deletes a game's files calls `backupBefore`
  (`components/providers/saves.tsx`) first.
- **Moving a game** copies the files, then updates the library, and deletes the old
  folder last. Stopping at any point leaves a game that works.
- **Copying from Steam** only reads Steam's folder. The backend finds it by app id,
  so the page never names a source. The version comes from the depots' manifests,
  and files another version leaves over aren't copied.

## Cloud

A [cloud](../guide/cloud.md) is a server of its own repository, `cloud`.

- **The backend** (`src-tauri/src/cloud/`) holds the token and makes every request; the
  page never gets the token. Connecting opens the server's page in the browser with a
  PKCE challenge, and ends with `<scheme>://cloud/connect`, taken only while one waits.
- **Saves:** `files/saves/remote.rs` sends this computer's newest backups the server
  lacks, and brings newer ones from other computers into the backups folder, where the
  question before a launch finds them.
- **Data** is what **Save to a file** writes, without presets and pictures.
  `src/lib/cloud/merge.ts` merges three versions: the last synced one, this
  computer's and the server's. New registries wait for the player.
- **When:** `components/providers/cloud.tsx` syncs at startup, soon after a change,
  every 15 minutes and on request, one at a time.

## Security

Registries are written by strangers, so the page can do little by itself:

- **Permissions:** `src-tauri/capabilities/` lists the plugin commands it may call. A
  new one fails with "not allowed" until you add it.
- **No shell:** games start through `start_game`, and folders open with `open_path`,
  which refuses programs.
- **Content security policy:** `csp` in `tauri.conf.json` allows scripts only from
  the app, and requests only to the app and the backend. `devCsp` is the same with
  what Vite needs, so change both.
- **Paths** from a registry are confined to the instance's folder.
- **Download sites** open in a window of their own. The launcher never passes a
  check or clicks for the player.
