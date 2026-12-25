---
name: create-brand
description: Create a custom brand of the launcher - its own name, identifier, links, logo, icons, theme, layout and built-in registry in a .env.<brand> file - or change an existing one. Use whenever the user wants a branded, white-label or renamed launcher, a launcher for their own game, server or community, a custom theme or icons built into the app, or mentions BRAND_ variables or --brand. Not for publishing games to people who already have the launcher (use create-registry).
---

# Create a brand

A brand is settings and assets, never code. If something seems to need a code change, stop and tell the user: brands share all the source, so an edit for one changes them all. `docs/branding/` is the full documentation; look values up there.

If the user only wants to publish games, a registry is enough: use `create-registry`.

## 1. Gather the facts

Take what you can from the request, propose the rest, and ask in one message. `<brand>` below is a short word such as `acme`: letters, digits, `-` and `_`, but not `local`, `development` or `production`, whose `.env` files Vite reads itself.

| Needed | Notes |
| --- | --- |
| `BRAND_NAME`, `BRAND_SHORT_NAME` | Full name; short name, also the default `Games/<folder>` |
| `BRAND_IDENTIFIER` | Reverse domain. Ask for a domain the user owns; don't make one up. |
| `BRAND_SCHEME` | The word links start with, like `acme` |
| What it is for | One game, many versions, or many games: decides the layout |
| Registry | A hosted `https://` address, or a file inside the app |
| Logo, icon, colours | The user's artwork, if there is any |

Have the user confirm the name, identifier and scheme. After a release, changing them loses players' settings, makes a separate app or breaks links.

## 2. Write `.env.<brand>`

Start from the closest full example in `docs/branding/examples.md`:

| The launcher is for | `BRAND_LAYOUT` | `BRAND_CUSTOM_REGISTRIES` |
| --- | --- | --- |
| Many games | `library` | either |
| One game with many versions | `versions` | must be `false` |
| One game, one version | `game` | must be `false` |

If `.env.<brand>` exists, read it and edit it instead of replacing it: it is gitignored, so there is no copy to go back to. Don't open `.env`; it can hold secrets and isn't needed.

- Quote values with spaces: `BRAND_NAME='Acme Launcher'`.
- Set only what differs. Until the logo, icons or theme exist, leave their variables out and LaunchLeg's are used.
- Set `BRAND_DISCORD_CLIENT_ID=none` unless the user has a Discord application. Left empty, the brand shows up through LaunchLeg's.
- Leave out the updater until there is a real endpoint and public key. The private key never goes in this file or the repository; the user makes and keeps it.

All variables: `docs/branding/reference.md`.

## 3. Add the look

Read `docs/branding/look.md` first.

- **Logo:** `public/<brand>/logo.svg`, the symbol alone, readable on dark. Then `BRAND_LOGO=<brand>/logo.svg`.
- **Icons:** keep the source artwork, square and simple enough for 16 pixels, in `branding/<brand>/`, then:

  ```sh
  yarn tauri icon branding/<brand>/icon.svg -o src-tauri/icons/<brand>
  ```

  In that new folder keep only `32x32.png`, `128x128.png`, `128x128@2x.png` and `icon.ico`. Then `BRAND_ICONS=src-tauri/icons/<brand>`.
- **Theme:** `src/themes/<brand>.css` with only the variables that differ, then `VITE_THEME=<brand>`. `src/app.css` describes every variable; don't edit it for a brand. The file replaces LaunchLeg's theme, which loads its fonts, so import the fonts here: `src/themes/launchleg.css` shows how, with `latin-ext` for Polish and `cyrillic` for Russian. A new font is a new `@fontsource/...` dependency, so ask before adding it. Keep text and buttons readable on their backgrounds.

If the user has no artwork, offer to draw a simple SVG or to stay with LaunchLeg's for now. Say which one the brand ended up with.

## 4. Add the games

Hosted is usually better: `BRAND_REGISTRY=https://...` changes games without a new release. Inside the app it is `public/<brand>/registry.json` and `BRAND_REGISTRY=/<brand>/registry.json`; write that file with the `create-registry` skill, and keep its images in `public/<brand>/` too.

## 5. Check it

```sh
node .claude/skills/create-brand/scripts/check-brand.mjs <brand>
```

It resolves the brand as a build does, without building, and prints the result and the files a release would carry. Fix what it reports, and compare the printed values with what the user asked for. If you added a theme, registry or other tracked file, also run `yarn lint` and, for a registry in the app, `yarn registry-validate public/<brand>/registry.json`.

Then the user can see it with:

```sh
yarn tauri dev --brand <brand>
```

Always go through `yarn tauri`, never `npx tauri` or `cargo tauri`, which skip the brand. Don't run `yarn build` or `yarn tauri build` to check your work: with Sentry credentials they upload source maps. Build only when the user asks for installers, with `STRIP_OTHER_BRANDS=true` (`docs/branding/README.md#7-build-it`).

## 6. Hand over

Report the files made, the values that can't change later, and whether the app was actually run or only checked. Always mention:

- `.env.<brand>` is gitignored: the user has to keep a copy, and CI needs the values another way.
- What is still LaunchLeg's (logo, icons, theme), and that without an updater set **before the first release**, that build can never update itself.
- The checklist in `docs/branding/README.md#before-you-release`.
