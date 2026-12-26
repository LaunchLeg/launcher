# Branding

A brand is a launcher built from this code with its own name, look, links and
games. It's a folder, `brands/<brand>/`, with a handful of settings, a logo and
icons. You don't change any code, and git ignores the folder, so the brand stays
out of this repository.

**Do you need one?** Only if you want to ship your own app. To publish games for
people who already have the launcher, a [registry](../registry/README.md) is
enough.

| Page | For |
| --- | --- |
| This one | Making a brand, step by step |
| [Examples](examples.md) | Complete brand files for four kinds of launcher |
| [Look](look.md) | Themes, logos and icons |
| [Reference](reference.md) | Every variable, folders, updates, releases |

LaunchLeg is the default brand, and the only one in this repository. Always use
`yarn tauri`, not `npx tauri` or `cargo tauri`: it applies the brand to the window,
the installer and the backend.

## Make your own

You need a [development setup](../development/README.md#set-up). The example brand
is called `acme`.

### 1. Create the brand

Save this as `brands/acme/brand.env`:

```sh
BRAND_NAME='Acme Launcher'
BRAND_SHORT_NAME=Acme
BRAND_IDENTIFIER=com.example.acme
BRAND_SCHEME=acme
BRAND_DISCORD_CLIENT_ID=none
```

| Value | What it decides | Can it change later? |
| --- | --- | --- |
| `BRAND_NAME` | The window title, the installer and the settings folder | No, players would lose their settings |
| `BRAND_IDENTIFIER` | Who the app is to the system. Use a domain you own, backwards. | No, it would be a new app |
| `BRAND_SCHEME` | Your links: `acme://` | Better not, old links would stop working |
| `BRAND_SHORT_NAME` | The games folder, `Games/Acme`, and the installer's publisher | Better not |

`none` turns the Discord activity off until you [set it up](reference.md#discord).

### 2. Run it

```sh
yarn tauri dev --brand acme
```

You have a launcher of your own, still with LaunchLeg's look. If a value is wrong,
the build stops and names it.

### 3. Add your logo and icons

1. Save your logo as `brands/acme/logo.svg`.
2. Make the icons from one square image:

   ```sh
   yarn tauri icon brands/acme/artwork/icon.svg -o brands/acme/icons
   ```

Files with these names are used without a setting.

[Look](look.md#logo-and-icons) has tips for both.

### 4. Choose your colours

Make a theme in `brands/acme/theme.css`. It only holds what differs from
LaunchLeg's look. See [Look](look.md#themes).

### 5. Add your games

Point the launcher to a [registry](../registry/README.md):

| Your registry is... | Set | Good for |
| --- | --- | --- |
| Hosted | `BRAND_REGISTRY=https://example.com/registry.json` | Changing games without a new build |
| Inside the app, in `brands/acme/registry.json` | Nothing | Having no server |

**Hosted is usually better.** With one inside the app, every new game or version
needs a new release. Its images go in `brands/acme/assets/`, and it names them as
`/acme/assets/card.webp`.

Then decide what players may add, and pick a layout:

```sh
BRAND_CUSTOM_REGISTRIES=false
BRAND_LAYOUT=versions
```

### 6. Set up updates

Do this **before your first release**: a build without updates can never update
itself. See [Updates](reference.md#updates).

### 7. Build it

```sh
STRIP_OTHER_BRANDS=true yarn tauri build --brand acme
```

The installers are in `src-tauri/target/release/bundle`. `STRIP_OTHER_BRANDS`
leaves the other brands' logos and files out. In PowerShell, set it first with
`$env:STRIP_OTHER_BRANDS = "true"`.

### 8. Keep it safe

Git ignores `brands/acme/`, so nothing backs it up, and `git clean -fdx` deletes it.
Make the folder a repository of its own. On another computer, clone it into
`brands/acme` again.

### Before you release

- [ ] `BRAND_NAME`, `BRAND_IDENTIFIER` and `BRAND_SCHEME` are final
- [ ] The launcher updates itself from one test version to the next
- [ ] The logo is readable on a dark background, and the icon at 16 pixels
- [ ] A game installs and starts on every system you support
- [ ] An `acme://` link opens the launcher
- [ ] You have read [What isn't branded](reference.md#what-isnt-branded)
