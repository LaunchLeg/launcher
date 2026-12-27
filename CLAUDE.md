# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

LaunchLeg is a Tauri 2 game launcher: a React 19 + Tailwind 4 + TypeScript page (`src/`, built by Vite) over a Rust backend (`src-tauri/`). Games come from JSON **registries**; each installed version is an **instance** with its own folder. The same source can build other **brands**, each from a gitignored folder `brands/<brand>/` (or a `.env.<brand>` file); LaunchLeg is the default and the only one kept here. [docs/development/](docs/development/README.md) is the full developer guide; this file is the short version.

## Commands

Yarn 1, Node ≥ 22.12, stable Rust.

```sh
yarn tauri dev                    # run the app (LaunchLeg Dev); --brand acme for the brand in brands/acme/
yarn verify                       # typecheck + biome + registry-schema --check + registry-validate --builtin + versions-check + vitest
yarn typecheck                    # tsc for the page and for vite.config.ts/scripts
yarn lint                         # biome check .   (yarn format writes fixes)
yarn test                         # vitest, src/**/*.test.ts and scripts/**/*.test.ts
yarn test src/lib/launch/env.test.ts      # one test file
yarn test src/test                        # whole pages over a fake backend (src/test/app.tsx, backend.ts)
yarn test -t "name of the test"           # tests matching a name
yarn registry-schema              # regenerate public/registry.schema.json after editing src/schema/registry.ts or src/schema/registry/
yarn registry-validate <file or url>       # check a registry: errors, and warnings for authors; --links asks its addresses too
yarn registry-fill <file> --dry-run       # fetch its https downloads and write their checksums

cd src-tauri
cargo test                        # Rust tests; cargo test <name> for one
cargo test providers::steam:: -- --ignored   # network tests (marked #[ignore])
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

- **Always run Tauri through `yarn tauri`** (`scripts/tauri.mjs`), never `npx tauri` or `cargo tauri`: the wrapper applies the brand to the window config, installer and Rust build.
- **Don't run `yarn build` / `vite build` to check that code compiles.** With Sentry credentials in `.env` it uploads source maps of the current tree, and it overwrites `dist/`. Verify with `yarn typecheck`, `yarn lint` and `yarn test`; ask before building a real bundle.
- `yarn dev` serves only the page in a browser, with no backend: useful for layout only.
- CI (`.github/workflows/checks.yaml`) runs `yarn verify` and the cargo checks, but only when started by hand, by a release (`release.yaml`, also by hand) or by the nightly build (`nightly.yaml`, on a schedule); run them yourself before committing. Don't add push or pull request triggers.

## Architecture

**Page vs backend.** The page owns state (registries, the library of installed instances, the download queue) and persists it as JSON files in the app's config folder through Tauri's fs/store plugins. The backend does what a webview can't: downloads (Steam depots, HTTPS, torrents), file work, patching, launching and watching game processes, Steam sign-in. Its folders mirror `src/lib/` where they meet: `providers/` (one module per download source: `steam/`, `torrent/`, `page/`, `https`, `release`), `download/` (what all downloads share), `files/` (confine, archives, file lists), `mods/`, `patches/`, `launch/`, `system/`, `registry/`.

**Commands.** The page calls Rust through `invokeCommand` (`src/lib/core/errors.ts`); progress comes back over Tauri channels. A new command must be added both to `generate_handler!` in `src-tauri/src/lib.rs` and to `COMMANDS` in `src/lib/core/commands.ts`, **in the same order** - `commands.test.ts` compares them - and needs an `errors.<command>.failed` text, shown when it fails without a key of its own. New Rust commands return `CommandError` (`src-tauri/src/error.rs`), whose message is a translation key (`errors.<name>`) plus placeholder values.

**Registries.** Format defined once as Zod schemas in `src/schema/registry.ts` (split under `src/schema/registry/`); `public/registry.schema.json` is generated from it (`yarn registry-schema`, `--check` fails on drift - commit both). The built-in registry is `BRAND_REGISTRY`, a URL (a file in `brands/<brand>/` or `public/<brand>/`, or https), matched by URL. Rules the schema can't express (repeated ids, unknown references, a kept executable) are in `src/schema/registry/checks.ts`. Registries live in `$APPCONFIG/registries/<id>/` (`src/lib/data/registry.ts`); their saved JSON keeps images' https addresses, and only installed games' images are cached there (`src/lib/data/registryAssets.ts`, synced by the registry provider from the library; Rust `assets.rs`, `drop_assets` removes the rest). A game or version with a new id (`renamedFrom`) goes on under the id the player has it by (`src/lib/library/renamed.ts`): the provider renames it in memory, so show versions with `shownVersion`, not `instance.version`.

**Downloads.** `src/lib/download/queue.ts` is a plain class the UI reads through `src/components/providers/download.tsx` (its parts are in `src/lib/download/queue/`); `src/lib/download/index.ts` dispatches each item to a per-source module (`steam.ts`, `https.ts`, `page.ts`, `release.ts`, `torrent.ts`) that calls the matching backend command. Sites that need the user (a Cloudflare check, a file host's download button) open in a window of their own (`src-tauri/src/providers/page/challenge.rs`); the launcher never passes a check or clicks for the user. Transfer settings are pushed to `src-tauri/src/download/settings.rs`. Any command that writes into an instance folder must call `seed::stop_in` first (torrent seeding), and paths from a registry must stay inside the instance folder (`src-tauri/src/files/confine.rs`). Files the player keeps (`keep` on the app and its mods) are put aside around every download and skipped by later patch tasks, `remove` and checksums (`src/lib/instance/keep.ts`, Rust `files/keep.rs`); their lists are matched in Rust only (`files/rules.rs`).

**Tasks and patches.** Instances, mods and mod versions list `tasks`: downloads, patch tasks (`"type": "patch"` plus a `kind`) and `choice`s between lists of them, resolved in `src/lib/tasks/resolve.ts`. Each enqueue is one job whose steps run strictly in order (`src/lib/tasks/steps.ts` turns tasks into steps: each download, and each run of adjacent patch tasks as one patch in its place). The app's own `patches[]` (`when: install|launch`) run after the instance's tasks or before every launch. Runner in `src/lib/patches/run.ts`, backend in `src-tauri/src/patches/`. Each patch runs as its own queue item, between `begin_patch` and `end_patch`: tasks report every file they change to `patches/backup.rs` (`Track`), which puts the files back when the patch fails, and when a mod is turned off (`src/lib/patches/undo.ts`). Scripts need user approval per content hash (`src/components/providers/script.tsx`). New patch kinds are new `kind`s (Zod union + Rust handler).

**Launching.** `src/lib/launch/instance.ts` runs pre-launch updates/patches and starts the game; the instance page only calls it. The backend's `start_game` (`src-tauri/src/launch/start.rs`, called by `src/lib/launch/game.ts`) confines the file to the install folder, builds the command line (on Windows a program with windows starts directly, so its exit code is known, and anything else through `cmd`; on Linux Proton, umu-launcher or the Steam Linux Runtime, in `src-tauri/src/launch/compat/`), spawns it, keeps its log and reports the end over a channel. The page has no shell and opens paths only with `open_path` (`src/lib/system/open.ts`); a strict CSP (`tauri.conf.json`: `csp`, and `devCsp`, which Vite sends) applies. One backend watcher (`src-tauri/src/launch/watch.rs`) finds the running games for the page, play time, the hidden window and Discord: `follow` it instead of scanning in a loop.

**Tools.** A registry's `tools` (emulators and other programs games open) are normalized to apps with one instance (`toolApp` in `src/lib/tools/core.ts`), so install, updates, move and uninstall reuse the app code. A game with `launch.file` starts in its tool: `launchTarget` (`src/lib/tools/target.ts`) gives the process to find and stop (the tool's program plus the game's file, matched by argument in Rust `GameFile.file`), and `launchInstance` prepares the game, then the tool (installing it via `src/lib/tools/install.ts` when missing), then starts the tool with its `run.args` (`src/lib/tools/run.ts`). The tool's games install under its `Games` folder (`toolGamesDir` in `src/lib/instance/dirs.ts`).

**Own games.** A game the player adds from their computer is a library entry with `own` set and nothing else: `ownApps` (`src/lib/library/own.ts`) makes an app of it, which the registry provider lists with the registries' games. Anything that writes, moves or deletes a game's files must leave entries with `own` alone.

**Branding.** A brand is `brands/<brand>/` (`brand.env` plus `logo.svg`, `icons/`, `theme.css`, `registry.json`, served as `/<brand>/...`). `scripts/brand.mjs` resolves `BRAND_*` env vars (documented in `.env.example`) and feeds three consumers: Vite's `__BRAND__` define (read via `BRAND` in `src/lib/core/brand.ts`), the `yarn tauri` wrapper (writes the gitignored `src-tauri/.brand.conf.json`), and Rust `option_env!`. App folders are named after `BRAND_NAME` (`src-tauri/src/system/app_dirs.rs`); dev runs get a " Dev" suffix and separate data. See [docs/branding/](docs/branding/README.md).

**Themes.** `VITE_THEME` picks `src/themes/<name>.css` via the `#theme` alias, or a brand folder's `theme.css`; defaults live in `src/app.css`.

## Conventions

- Imports use the `#`, `#components`, `#lib`, `#pages`, `#schema` aliases with a `.js` extension (`import ... from "#lib/core/commands.js"`), even for `.ts`/`.tsx` files.
- Biome: tabs, double quotes, organized imports. It errors on hooks after an early return; only fix `useExhaustiveDependencies` warnings when you can confirm the effect's behaviour.
- **No `localStorage`.** Global settings go in the preferences store (`src/lib/settings/preferences.ts`); per-game data in the library files (`library/<appId>/...`).
- **A new launcher or downloads setting** also goes in `SETTINGS` (`src/lib/settings/index.ts`), so Ctrl K finds it.
- **Brand text** uses `BRAND`, never a literal product name.
- **Styling** uses theme token utilities only (`bg-surface`, `text-fg-muted`, `border-line`, `rounded-card`, ...). No raw Tailwind palette colours, hex values or plain `rounded-sm/md/lg/full` in components; add a token to `src/app.css` if one is missing. Icons are Remix outlined (`Ri*Line`) by default.
- **User-facing strings and errors** are translation keys. Add a key to all four files in `src/locales/` (`en`, `it`, `pl`, `ru`).
- **Locale files**: nested, sorted keys, 2-space indent, LF, no trailing newline. Biome skips them; don't reformat them. They are the only copy of the texts: translators edit them in the repository, by hand or with Fink (`project.inlang/`), and there is no translation server. Leave an untranslated key out of a language's file: the app falls back to English, and shows the key only when English lacks it too. `t` comes from use-intl's `useTranslations()`, or use `translate` (`src/lib/core/i18n.ts`) outside React; keys are typed from `en.json`. Messages are ICU (`{name}`, plurals; an apostrophe before `{` escapes it). Write apostrophes as a plain `'`, dashes as `-` and ellipses as `...`, not U+2019, U+2014 or U+2026.
- Version lives in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`; change all three (`yarn versions-check`).
- Line endings are LF everywhere (`.gitattributes`).
- Commits: [Conventional Commits](https://www.conventionalcommits.org/), `type(scope): description` with an optional scope and a short imperative, lowercase description (`fix(steam): resume a paused download`); `!` marks a breaking change. No `Co-Authored-By` or other AI credit trailer. One logical change per commit: keep large changes as several small commits that each pass the checks. The `conventional-commits` skill (`.claude/skills/`) has the types and the steps.
