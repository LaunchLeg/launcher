# Look

## Themes

A theme is a CSS file that sets variables. A brand's is `brands/<brand>/theme.css`.
Whatever you leave out keeps LaunchLeg's value.

```css
/* brands/acme/theme.css */
@import "@fontsource/inter/latin-400.css";
@import "@fontsource/inter/latin-700.css";
@import "@fontsource/inter/latin-ext-400.css";
@import "@fontsource/inter/latin-ext-700.css";

:root {
	--font-body: "Inter", sans-serif;
	--color-canvas: #101418;
	--color-surface: #182026;
	--color-accent-400: #4fae84;
	--color-accent-500: #2f7d5b;
	--radius-button: 0;
}
```

Run `yarn tauri dev --brand acme` and edit the file: the launcher shows your
changes as you save.

**Which variables are there?** The common ones are in
[Custom themes](../guide/themes.md#all-variables), and
[`src/app.css`](../../src/app.css) describes every one. Themes in the app and the
files players pick use the same variables. A theme in the app can also use
`@import`, fonts and any other CSS.

### Recipes

| To... | Set |
| --- | --- |
| Have square corners everywhere | `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-pill` to `0` |
| Have uppercase, condensed buttons | `--font-display`, and the `--button-*` variables |
| Change the shape of game cards | `--aspect-app-card`. Images are cropped to it. |
| Move the parts of the instance page | `--dock-*`, `--progress-*` and `--instance-*` |
| Change something only in dialogs | `dialog { --color-line: #414d56; }` |
| Change something only when it's narrow | `@container dock (width < 48rem) { ... }` |

### Fonts

Fonts ship with the app, so nothing is fetched from a font service.

1. Add the font from [Fontsource](https://fontsource.org/): `yarn add @fontsource/inter`.
2. Import only the weights you use. Take `latin-ext` too, for Polish and other
   accented letters, and `cyrillic` for Russian if the font has it.
3. Name it in `--font-body`, `--font-display` or `--font-mono`.

## Your cloud

If you run a [cloud](https://github.com/LaunchLeg/cloud) for your launcher, its panel can
have the same theme, fonts and logo:

```sh
yarn cloud-theme --brand acme
```

This makes the folder `cloud-brand/` and prints what to set on the server.
[A server for one launcher](https://github.com/LaunchLeg/cloud/blob/main/docs/branding.md)
says where it goes. Run it again after you change the theme.

To have your players use this server and no other, set its address in `brand.env`:

```sh
BRAND_CLOUD_URL=https://cloud.example.com
```

The panel has the launcher's buttons, fields, cards and sidebar, so the same variables and
class names count. It has none of the game pages.

## The credit to LaunchLeg

A launcher with a brand of its own shows **Powered by LaunchLeg**, with a link to
the project on GitHub, under **Launcher settings → General → About**.

## Logo and icons

| | Logo | Icons |
| --- | --- | --- |
| Where it shows | In the sidebar beside the name, and as the page's icon | Window, taskbar, installer |
| Where it goes | `brands/<brand>/logo.svg` | `brands/<brand>/icons/` |
| Variable, for another name | `BRAND_LOGO=mark.png` | `BRAND_ICONS=app-icons` |
| Tips | An SVG of the symbol alone, without the name. Make it readable on dark. | One square image, simple enough for 16 pixels |

Make all icons from one PNG or SVG:

```sh
yarn tauri icon brands/<brand>/artwork/icon.svg -o brands/<brand>/icons
```

Keep `32x32.png`, `128x128.png`, `128x128@2x.png` and `icon.ico`, and delete the
rest: they're for systems the launcher doesn't support.

Keep the original artwork in the brand's folder too, such as in `artwork/`. The app
doesn't ship it.

**For Discord,** upload a PNG of your logo as well. See
[Discord](reference.md#discord).
