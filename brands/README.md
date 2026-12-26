# Brands

Launchers of your own, each in a folder here. Git ignores everything but this
file, so a brand stays out of the launcher's repository, and pulling changes
never touches it.

```
brands/acme/
  brand.env        the settings (BRAND_*); the only file you need
  logo.svg
  icons/           made by: yarn tauri icon <image> -o brands/acme/icons
  theme.css
  registry.json    the games, unless brand.env names a hosted registry
  assets/          the registry's images, named as /acme/assets/...
```

```sh
yarn tauri dev --brand acme
```

Leave a file out and LaunchLeg's is used. See
[Branding](../docs/branding/README.md) for the steps.

**Keep a copy.** Git doesn't back these folders up, and `git clean -fdx` deletes
them. Make each brand a repository of its own, cloned here: `git clone <url>
brands/acme`.
