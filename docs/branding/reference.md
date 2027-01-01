# Branding reference

- [Where values come from](#where-values-come-from)
- [The brand's folder](#the-brands-folder)
- [Variables](#variables)
- [Layouts](#layouts)
- [What players may add](#what-players-may-add)
- [The app's folders](#the-apps-folders)
- [Updates](#updates)
- [Discord](#discord)
- [Error reports](#error-reports)
- [Other brands' files](#other-brands-files)
- [What isn't branded](#what-isnt-branded)
- [How it works](#how-it-works)

## Where values come from

The first one that has a value wins:

1. the environment, such as a CI variable
2. the brand: only the `BRAND_*` values and `VITE_THEME` of its `brand.env`, and the
   files in its folder
3. `.env`
4. LaunchLeg's own value

Pick the brand with `--brand <brand>` or `BRAND_ENV=<brand>`. Values are read
when the launcher is built, so a change needs a new build.

## The brand's folder

| In `brands/<brand>/` | What it is |
| --- | --- |
| `brand.env` | The settings. Needed, even if it's short. |
| `logo.svg`, `icons/`, `theme.css`, `registry.json` | Used by these names unless `brand.env` says otherwise |
| Anything else | Yours. It ships only if the registry inside the app names it, as `/<brand>/<file>`. |

- Paths in `brand.env` start at the brand's folder.
- The folder's name is letters, digits, `-` and `_`, and not `launchleg`.
- **Without a folder,** a brand can be a file in the root of the repository,
  `.env.<brand>`, with its files in `public/<brand>/`, `src/themes/` and
  `src-tauri/icons/<brand>/`. The variables then name them, as in
  `BRAND_LOGO=<brand>/logo.svg`. If a brand has both, the folder is used.

## Variables

All are optional. A value that can't work stops the build with a message that
names it.

### Identity

| Variable | What it is | Default |
| --- | --- | --- |
| `BRAND_NAME` | The full name: window, installer, and the [app's folders](#the-apps-folders). No `\ / : * ? " < > \|`. | `LaunchLeg` |
| `BRAND_SHORT_NAME` | The logo's description, and the default of the next two | the name |
| `BRAND_PUBLISHER` | The installer's publisher | the short name |
| `BRAND_FOLDER` | Where games go: `<home>/Games/<folder>` | the short name |
| `BRAND_DESCRIPTION`, `BRAND_LONG_DESCRIPTION` | Texts in the installer, and in Linux app stores | `Game launcher`, and the short one |
| `BRAND_IDENTIFIER` | The app's id, such as `com.example.acme`. Needed once the name, short name or scheme differs from LaunchLeg's. | `app.launchleg.launcher` |
| `BRAND_SCHEME` | The word links start with, in lowercase | `launchleg` |
| `BRAND_BINARY` | The program's file name, without `.exe` | the name, like `acme-launcher` |
| `BRAND_DATA_DIR` | A folder in the player's home for the list of Steam accounts | `.<scheme>` |
| `BRAND_USER_AGENT` | What download servers see | the name without spaces |

### Look

| Variable | What it is | Default |
| --- | --- | --- |
| `VITE_THEME` | A file in `src/themes/`, without `.css` | the folder's `theme.css`, or `launchleg` |
| `BRAND_LOGO` | An image in the brand's folder | `logo.svg`, or LaunchLeg's |
| `BRAND_ICONS` | A folder made by `yarn tauri icon` | `icons`, or LaunchLeg's |
| `BRAND_LAYOUT` | `library`, `versions` or `game`. See [Layouts](#layouts). | `library` |
| `BRAND_CUSTOM_THEME` | Whether players may pick a theme of their own | `true` |
| `BRAND_START_MAXIMIZED` | Whether the window opens maximized the first time; later it opens as it was left | `true` |

### Games

| Variable | What it is | Default |
| --- | --- | --- |
| `BRAND_REGISTRY` | The built-in registry: a `.json` file in the brand's folder, or an `https://` address | `registry.json`, or an empty one |
| `BRAND_REGISTRY_REFRESH_MINUTES` | How often registries refresh, from 1 to 10080 | `10` |
| `BRAND_CUSTOM_REGISTRIES` | Whether players may add registries | `true` |
| `BRAND_CUSTOM_MODS` | Whether players may add their own mods | `true` |
| `BRAND_CUSTOM_ARTWORK` | Whether players may give games their own pictures | `true` |
| `BRAND_HIDE_REGISTRY_URL` | Whether to keep the built-in registry's address out of logs, report data and clouds. It can still be found in the app's files and network traffic. | `false` |
| `BRAND_SHARE_PAGE` | An `https://` page that opens the links players share. It gets `#apps/<game>` after its address and has to open `<scheme>://apps/<game>`. Without one, shared links use the scheme directly. A launcher with one game and `BRAND_CUSTOM_REGISTRIES=false` has no **Share...**. | LaunchLeg's page with LaunchLeg's scheme, otherwise none |

### Services

| Variable | What it is | Default |
| --- | --- | --- |
| `BRAND_UPDATER_ENDPOINT`, `BRAND_UPDATER_PUBKEY`, `BRAND_UPDATER_NIGHTLY_ENDPOINT` | See [Updates](#updates) | none |
| `BRAND_DISCORD_CLIENT_ID`, `BRAND_DISCORD_LOGO` | See [Discord](#discord) | LaunchLeg's application, and the scheme |
| `BRAND_CLOUD` | Whether players may connect a [cloud server](../guide/cloud.md). With `false` its settings are gone, links to connect one are refused, and one connected before is left unused. | `true` |
| `BRAND_CLOUD_URL` | Your own [cloud server](look.md#your-cloud), like `https://cloud.example.com`. Players sign in to it with a button, in the settings and on the first start, instead of entering an address. They can't connect any other. One connected before is left unused. | none |
| `BRAND_ERROR_DSN` | See [Error reports](#error-reports) | none |

## Layouts

| Layout | Made for | The sidebar shows |
| --- | --- | --- |
| `library` | Many games | **Library**, **Browse** and the player's games |
| `versions` | One game with many versions | The versions, under each game if there are several |
| `game` | One game with one version | Games as icons, in a narrow bar |

- `versions` and `game` show only the built-in registry, so they need
  `BRAND_CUSTOM_REGISTRIES=false`.
- With one game and one version there's nothing to choose. The sidebar then goes
  away, in both, and so does the version's name on the game's page.
- With one game, its page leaves out the tags and the platform.
- `game` turns into `versions` when a game has more than one version.

## What players may add

| | `true` | `false` |
| --- | --- | --- |
| `BRAND_CUSTOM_REGISTRIES` | Players add any registry | Only yours. **Add registry** is gone, and links to add one are refused. Most texts speak of the game list and not of registries, and errors say to report them to the `BRAND_NAME` team. Mods that [bring files before every launch](../registry/examples.md) come without asking the player. |
| `BRAND_CUSTOM_MODS` | Players add files as mods | Only the registry's mods. **Custom mods** is gone, and so is **Mods** for a game that has none. |
| `BRAND_CUSTOM_THEME` | Players pick a [theme](../guide/themes.md) of their own | Only the brand's look. **Custom theme** is gone. |
| `BRAND_CUSTOM_ARTWORK` | Players give games their own cover and background | Only the registry's pictures. Players still set a name and a note, and a game they add themselves keeps its cover. |

If you switch to `false` in an update, what players added is hidden and not
deleted. It returns if you switch back. Files their mods put in a game stay there.

## The app's folders

Named after `BRAND_NAME`:

| | Windows | Linux |
| --- | --- | --- |
| Settings, library, registries | `%APPDATA%\<name>` | `~/.config/<name>`, `~/.local/share/<name>` |
| Caches | `%LOCALAPPDATA%\<name>\Data` | `~/.local/share/<name>/Data` |

**Don't rename a released brand:** players would start over with empty folders.

`yarn tauri dev` adds " Dev" to the names, `.dev` to the identifier and `-dev` to
the scheme.

## Updates

A build updates itself when it has an endpoint and a public key.

1. **Make a key pair,** and keep the private key safe. If you lose it, you can't
   send updates to the builds that are out.

   ```sh
   yarn tauri signer generate
   ```

2. **Add the server and the public key** to your `brand.env`. The launcher fills in
   the parts in braces:

   ```sh
   BRAND_UPDATER_ENDPOINT=https://updates.example.com/{{target}}-{{arch}}/{{current_version}}
   BRAND_UPDATER_PUBKEY=<the public key>
   ```

3. **Build with the private key** in `TAURI_SIGNING_PRIVATE_KEY`, and its password
   in `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The build then also makes the signed
   update files for your server.

**A nightly channel** is optional. With a second address in
`BRAND_UPDATER_NIGHTLY_ENDPOINT`, players can choose **Nightly** in the settings and
get its builds too. Their versions have to look like `1.0.1-nightly.20260131`, and the
key is the same.

What the server has to answer is in
[Tauri's updater guide](https://v2.tauri.app/plugin/updater/).

> The release workflow in this repository builds LaunchLeg and updates it from the
> repository's GitHub releases, with no server of its own. To do the same for your
> brand, change its build steps in a fork. See
> [Releasing](../development/releasing.md#publishing).

## Discord

While a game runs, the player's profile shows its name, "Playing via Acme Launcher", its
picture with your logo in the corner, and the time.

1. Create an application at
   [discord.com/developers/applications](https://discord.com/developers/applications).
2. Under **Rich Presence → Art Assets**, upload your logo as a PNG, best at
   1024 × 1024. Its file name becomes its name.
3. Set both:

   ```sh
   BRAND_DISCORD_CLIENT_ID=123456789012345678
   BRAND_DISCORD_LOGO=acme
   ```

`BRAND_DISCORD_LOGO` can also be an `https://` address. Set the id to `none` for no
activity at all. If you leave it empty, LaunchLeg's application is used, which
doesn't have your logo.

A game's picture is the registry's [`icon`](../registry/reference.md#images). For
images inside the app, see
[`branding/discord`](../../branding/discord/README.md).

## Error reports

Set `BRAND_ERROR_DSN` to the DSN of your own Sentry or GlitchTip project, like
`https://key@errors.example.com/1`. Players get a switch to turn reports off.
Without it, nothing is ever sent.

Anyone can read the DSN in the app, which is fine: it only allows sending. Tell
your players what a report holds. The list is in
[Privacy](../guide/files-and-privacy.md#error-reports).

## Other brands' files

Files in `brands/` ship only with their own brand, and only the ones it uses. A
normal build still carries everything in `public/`. For a release, set `STRIP_OTHER_BRANDS=true`, and only these are
included:

- your logo and icons
- your registry, if it's inside the app, and the files it names
- the files directly in `public/`

To check that nothing is missing, run it that way once:

```sh
STRIP_OTHER_BRANDS=true yarn tauri dev --brand acme
```

It isn't a `BRAND_` variable, so a brand can't set it.

## What isn't branded

- **Translations** in `src/locales/`.
- **The version number,** which all brands share.

## How it works

[`scripts/brand.mjs`](../../scripts/brand.mjs) reads and checks the values, then
hands them to three places:

| Part | How |
| --- | --- |
| The page | [`vite.config.ts`](../../vite.config.ts) defines `__BRAND__`, which code reads as `BRAND` from [`src/lib/core/brand.ts`](../../src/lib/core/brand.ts) |
| Window and installer | [`scripts/tauri.mjs`](../../scripts/tauri.mjs) writes `src-tauri/.brand.conf.json`, which Tauri merges over `tauri.conf.json` |
| The Rust backend | Reads its values with `option_env!` when it's compiled |
