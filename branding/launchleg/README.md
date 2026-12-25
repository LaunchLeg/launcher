# LaunchLeg brand

The logo, the pictures made from it, and the rules that keep them looking alike.

## The idea

The logo is a block with a play button cut into it. In larger pictures it lifts
out of a platform of the same blocks: many games, and the one you start. The
place it left stays lit.

## Files

| File | For |
| --- | --- |
| `logo-dark.svg`, `logo-light.svg` | The full logo, on dark and on light backgrounds |
| `mark.svg` | The block alone, on light backgrounds. For dark ones, use `public/launchleg/logo.svg` |
| `icon.svg` | The app icon |
| `github/banner.svg` | The top of the README, on light and dark pages |
| `github/social-preview.png` | GitHub: **Settings → General → Social preview** |
| `github/avatar.png` | The picture of a GitHub organization or another profile |
| `web/og-image.png` | The website's link preview (`og:image`), 1200 × 630 |
| `web/hero.svg` | The platform for the website, with no background. For dark pages only |
| `web/favicon.svg`, `web/favicon.ico` | Browser tabs. The block is larger than in the app icon, to read at 16 px |
| `web/apple-touch-icon.png` | The iPhone and iPad home screen |
| `web/icon-*.png` | The web app manifest. `icon-maskable-512.png` has the purpose `maskable` |

The `.svg` next to a `.png` is its source: edit that and export the PNG at the same
size. All text in them is outlines, so no font is needed.

In `hero.svg`, the lifted block is the group `#launched`. Inline the file in the
page to move that block alone.

## Colors

| Color | Value | For |
| --- | --- | --- |
| Navy | `#0C1426` | Background, and the gaps between blocks |
| Light blue | `#9EC3FF` | Top of the block |
| Blue | `#3B82F6` | Left side, and "Leg" on dark backgrounds |
| Deep blue | `#1D5BC7` | Right side, and "Leg" on light backgrounds |
| White | `#FFFFFF` | Play button, and "Launch" on dark backgrounds |
| Soft text | `#B0BAD0` | Text under the logo |
| Quiet blocks | `#2F4C82`, `#1F3666`, `#182A52` | Top, left and right of the other blocks, fading into the navy with distance |
| Empty place | `#3A66BD` | Where the lifted block stood |

The colors of the app itself are in `src/app.css`.

## Type

The name in the logo is drawn: use the files, don't type it. Everything else is
Roboto, as in the app, in weights 400, 500 and 600, with Roboto Mono for code.

## Rules

- Light always comes from above: the top is the lightest side, the right the darkest.
- Every block is a cube with equal edges. A higher place is two cubes stacked, never
  a taller block.
- Colors are flat: no gradients, glows or shadows.
- Only one block is bright, and it is the logo.
- Leave free space around the logo, at least a quarter of the block's width.
- Don't recolor, tilt or stretch the logo.
