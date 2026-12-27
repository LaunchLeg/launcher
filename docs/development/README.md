# Development

LaunchLeg is a [Tauri 2](https://v2.tauri.app/) app: a React and TypeScript page
in `src/`, over a Rust backend in `src-tauri/`.

| Page | For |
| --- | --- |
| This one | Setting up, running, checking, conventions |
| [Architecture](architecture.md) | How the code fits together |
| [Translations](translations.md) | Editing texts and adding a language |
| [Releasing](releasing.md) | Installers, signing and publishing |
| [Before a release](release-checks.md) | What to try by hand |

## Set up

You need:

- [Node.js](https://nodejs.org/) 22.12 or newer
- [Yarn](https://classic.yarnpkg.com/) 1
- [Rust](https://www.rust-lang.org/tools/install), stable
- the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/): the C++
  Build Tools on Windows, `webkit2gtk-4.1` and a few more packages on Linux

```sh
yarn install
yarn tauri dev
```

The first run compiles the backend, which takes a while.

**Always use `yarn tauri`,** never `npx tauri` or `cargo tauri`. It applies the
[brand](../branding/README.md). Add `--brand acme` to run the one in `brands/acme/`.

**Settings for your machine** go in `.env`. Copy
[`.env.example`](../../.env.example), which explains each value. All are optional.

### The dev app is a separate app

`yarn tauri dev` runs "LaunchLeg Dev", next to an installed launcher and without
touching its data:

| | Installed | Dev |
| --- | --- | --- |
| Settings and library | `<config>/LaunchLeg` | `<config>/LaunchLeg Dev` |
| Games | `~/Games/LaunchLeg` | `~/Games/LaunchLeg Dev` |
| Steam accounts | `~/.launchleg` | `~/.launchleg-dev` |
| Links | `launchleg://` | `launchleg-dev://` |

It starts empty. To have something to test with, add
[`docs/examples/mods-test-registry.json`](../examples/mods-test-registry.json) with
**Add registry → Choose a JSON file**. It installs in seconds. A registry in
`public/` can be added by its address there, like `/launchleg/registry.json`. On
Linux a file at that path on disk comes first.

`yarn dev` runs only the page, in a browser. Without the backend nothing
downloads or starts, so it's only good for layout work.

## Check your changes

Run these before you commit. CI has the same checks, but starts only by hand.

```sh
yarn verify
```

```sh
cd src-tauri
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

`yarn verify` runs all of these:

| Command | Checks |
| --- | --- |
| `yarn typecheck` | TypeScript |
| `yarn lint` | Biome's rules and formatting. `yarn format` fixes most. |
| `yarn registry-schema --check` | The generated schema is current, and the example registries are valid |
| `yarn registry-validate --builtin` | The registries in `public/` |
| `yarn versions-check` | The version is the same in all three places |
| `yarn test` | Unit and page tests |

To run less:

```sh
yarn test src/lib/launch/env.test.ts    # one file
yarn test -t "name of the test"         # by name
cargo test providers::steam::           # one Rust module
```

Rust tests that need the network are skipped. Run them with
`cargo test providers::steam:: -- --ignored`.

> **Don't run `yarn build` just to see if the code compiles.** With Sentry
> credentials in `.env`, it uploads source maps. `yarn typecheck` is enough.

## Common tasks

| Task | Steps |
| --- | --- |
| **Add a command** the page can call | Write it in Rust, returning `CommandError`. Add it to `generate_handler!` in `src-tauri/src/lib.rs` and to `src/lib/core/commands.ts`, **in the same order**. Add an `errors.<command>.failed` text. |
| **Add a field to registries** | Edit `src/schema/registry/`, run `yarn registry-schema`, and commit `public/registry.schema.json` too. Update the [registry docs](../registry/reference.md). |
| **Add a kind of patch task** | Add it to the union in `src/schema/registry/patches.ts`, and a handler in `src-tauri/src/patches/` |
| **Add a text** | See [Translations](translations.md) |
| **Add a colour or corner** | A variable in `src/app.css`, with LaunchLeg's value |

## Conventions

- **Imports** use the `#lib`, `#components`, `#pages` and `#schema` aliases, and end
  in `.js`, also for TypeScript files.
- **Styles** use the theme's utilities only: `bg-surface`, `text-fg-muted`,
  `rounded-card`. No Tailwind palette, hex values or plain `rounded-md`.
- **The product's name** is `BRAND.name`, never written out.
- **Texts and errors** are translation keys.
- **Nothing in `localStorage`.** Settings go in the preferences store, and data
  about a game in its library files.
- **Paths from a registry** must stay inside the instance's folder. Check new ones
  with `src-tauri/src/files/confine.rs`.
- **Accessibility:** announce what happens away from the focus with `announce`
  (`src/lib/system/announce.ts`). What works with Tab, Enter and Escape works with
  a controller too. Whatever only a background or shadow shows needs a
  `forced-colors` rule in `src/app.css`.
- **Biome's warnings about effect dependencies:** fix one only if you can tell what
  the effect will do afterwards.
- **Line endings** are LF.
- **Commits** are small, pass the checks, and follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): description`, such as `fix(steam): resume a paused download`. The scope is optional.

## Scripts

| Command | What it does |
| --- | --- |
| `yarn tauri <command>` | Tauri's CLI, with the brand. Takes `--brand`. |
| `yarn registry-schema` | Writes `public/registry.schema.json` |
| `yarn registry-validate <file or address>` | [Checks a registry](../registry/publishing.md#check-it), with `--links` its addresses too |
| `yarn registry-fill <file>` | [Fills in checksums](../registry/downloads.md#making-them) |
| `yarn checksums <file or folder>` | Prints checksums |
| `yarn licenses` | Writes [the licences of everything the launcher includes](releasing.md#licences) |
| `node scripts/nightly.mjs <day>` | Sets the version of [a nightly build](releasing.md#nightly-builds) |
| `node scripts/update-manifest.mjs <folder>` | Writes `latest.json` for [a release's updates](releasing.md#publishing) |
