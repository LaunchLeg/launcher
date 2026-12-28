# Custom themes

Change the launcher's colours, fonts, corners and more with a CSS file. You don't
have to build anything. (Making a theme part of a launcher you ship is covered in
[Branding](../branding/look.md).)

## Try one

1. Download the [light theme](../examples/light-theme.css).
2. Open **Launcher settings → General → Display → Custom theme** and press **Choose
   file**.

The look changes at once. **Remove** goes back to the normal one.

## Make your own

A theme sets CSS variables on `:root`. Set only what you want to change:

```css
/* Warm and square */
:root {
	--color-canvas: #14110f;
	--color-surface: #1f1a17;
	--color-raised: #2a2320;
	--color-accent-400: #e08a4a;
	--color-accent-500: #b85f1f;
	--radius-button: 0;
}
```

The launcher keeps its own copy, so **pick the file again after every edit**.

Many variables follow others. Changing `--color-accent-400`, for example, also
recolours focus rings and progress bars.

### Common changes

| To... | Set... |
| --- | --- |
| Change the accent colour | `--color-accent-200` to `--color-accent-700` |
| Darken the background | `--color-canvas` (page), `--color-surface` (cards), `--color-raised` (controls) |
| Use another font | `--font-body: "Segoe UI", sans-serif;` The font must be installed on your computer. |
| Make every corner square | `--radius-sm`, `--radius-md`, `--radius-lg` and `--radius-pill` to `0` |
| Remove shadows | The `--shadow-*` variables to `0 0 #0000`, not `none` |
| Change something in one place only | Another selector: `dialog { --color-line: #414d56; }` |
| Make a light theme | Also `color-scheme: light`, and dark `--color-line-*` and `--color-tint-*` |

### All variables

| Group | Variables |
| --- | --- |
| Fonts | `--font-body`, `--font-display` (headings, buttons), `--font-mono` |
| Backgrounds | `--color-canvas`, `--color-surface`, `--color-raised`, `--color-edge`, `--color-well` (fields), `--color-sidebar` |
| Text, bright to faint | `--color-fg-strong`, `--color-fg`, `--color-fg-soft`, `--color-fg-muted`, `--color-fg-subtle`, `--color-fg-faint`, `--color-on-accent` |
| Lines and tints | `--color-line-*`, `--color-tint-*` |
| Accent and status | `--color-accent-*`, `--color-focus`, `--color-highlight`, `--color-danger-*`, `--color-warning` |
| Controls | `--color-button-*`, `--color-nav-*`, `--color-switch-*`, `--color-progress`, `--color-scrollbar` |
| Corners | `--radius-*`, one for each kind of element, such as `--radius-card` |
| Shadows | `--shadow-*` |
| Text styles | `--button-*`, `--heading-*`, `--label-*` |
| Instance page | `--dock-*`, `--progress-*`, `--shade-*`, `--instance-*` |
| Missing game art | `--art-fallback`, such as `url("data:image/png;base64,...") center / cover` |

[`src/app.css`](../../src/app.css) lists each one with its default.
Variables may change when the launcher updates. Old ones simply stop working.

## What a theme can't do

A theme only changes the look, so one from a stranger can't run code or contact a
server. The launcher ignores:

- everything but variables and `color-scheme`
- `@import`, `@font-face` and `@keyframes`
- web addresses, so images have to be inside the file as `data:`
- values with a backslash

It can still hide things or make text unreadable, so look before you use it.

## Problems

| Problem | Try this |
| --- | --- |
| "The theme sets nothing the launcher can use" | Put the variables inside `:root { ... }`. Tailwind's `@theme` doesn't work here. |
| One variable does nothing | Check its spelling, and the semicolon on the line before |
| "The theme file is larger than 5 MB" | Use smaller images |
| The launcher is unreadable | Close it, delete `theme.css` from the [settings folder](files-and-privacy.md#where-things-are), and start it again |
