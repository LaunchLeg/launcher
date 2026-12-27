---
name: create-registry
description: Create a LaunchLeg game registry (the JSON file that lists games, versions, downloads, mods and tools), or add games and versions to one, and validate it. Use whenever the user wants a new registry, wants to make a game, old Steam build, emulator, private server or mod installable through the launcher, or mentions a registry.json, even if they only say "add this game to the launcher". Not for changing the registry format itself (src/schema/registry).
---

# Create a registry

A registry is data, not code: one JSON file. The documentation in `docs/registry/` describes every field and stays current with the schema, so look fields up there instead of relying on memory. The launcher refuses a whole registry over one wrong field, which is why every change ends with the validator.

## 1. Gather the facts

Collect these from the request and any files or links given. Ask for what is missing in one message:

- **Where it goes.** A hosted registry can be saved wherever the user wants. One shipped inside a brand is `brands/<brand>/registry.json`. Leave `public/launchleg/registry.json` alone unless the user means LaunchLeg's own built-in registry.
- **Registry:** `id`, `name`, `description`.
- **Each game:** name, versions, where each version's files come from, the file that starts it and its system, and addresses for `logo`, `card` and `background`.

Never invent download addresses, Steam depot or manifest ids, `steamAppId`, checksums or image addresses. A made-up one passes validation and fails only for the player, or merges two different games into one. If the user wants a draft before they have a value, use an `https://example.com/...` address and list every placeholder at the end. For a value without an obvious placeholder, leave out the optional field or ask.

Ids and versions shouldn't change after release (they name folders and links), so show the ones you picked. One that has to change lists the old one in `renamedFrom`. An app's id starts with the registry's: `example.mygame`.

## 2. Start from the closest example

Read only the one that fits, from `docs/examples/`; `docs/registry/examples.md` explains each and has more, smaller setups.

| The user wants | Start from |
| --- | --- |
| A game from a zip or other direct link | `first-registry.json` |
| Old builds of a Steam game | `old-versions.json` |
| A game connected to their own server | `private-server.json` |
| A game with mods, a loader or presets | `modded.json` |
| Console games and an emulator | `emulator.json` |
| Linux builds, mirrors, split archives, GitHub releases, installers | the matching section of `docs/registry/examples.md` |

Then look up what the example doesn't cover:

| Topic | Page in `docs/registry/` |
| --- | --- |
| Fields of games and versions, launch, saves, images, tags | `reference.md` |
| Download sources, archives, checksums | `downloads.md` |
| Mods, updates, DLC | `mods.md` |
| Changing files, scripts, installers | `patches.md` |
| Emulators and other tools | `tools.md` |

## 3. Write it

Indent with tabs. Set `$schema` to the relative path of `public/registry.schema.json` when the file is in this repository (`"../../public/registry.schema.json"` from `brands/<brand>/`). For a file kept elsewhere, leave it out unless a copy of the schema is beside it.

Easy to get wrong:

- `manifestId` is a string. As a JSON number it loses digits.
- If everything in an archive is inside one top folder, use `"extract": { "stripRoot": true }`, or `executable` won't be found.
- Paths are relative to the version's folder, use `/`, and never contain `..`.
- A string `executable` means Windows. For Linux use `{ "windows": ..., "linux": ... }` and mark each system's downloads with `os`.
- `os` is the system the files are for, not the player's.
- A game with a `platform` needs `launch.file` and a tool, not an `executable`.
- `page` downloads need a checksum, since ads can start downloads of their own.
- Prefer any other patch kind to `script` and `program`: those ask the player for permission and can't be undone.
- Images are `https://` addresses. Only a registry in `brands/<brand>/` may also use served paths such as `/<brand>/assets/card.webp`.

## 4. Check it

```sh
yarn registry-validate <file>
```

Add `--links` to ask every address whether it still answers; it downloads nothing.

Fix every error. Fix warnings too, or tell the user why one stays.

Checksums are what let the launcher detect damage and offer updates, so add them once the addresses are real. `registry-fill` downloads every file in full to hash it, even with `--dry-run`: for large games, ask first.

```sh
yarn registry-fill <file>                # every https download
yarn registry-fill <file> --only 1.0     # one version
```

For big archives, a map of the unpacked files made with `yarn checksums` gives smaller updates and repairs: see `docs/registry/downloads.md#checksums`.

For a file in this repository, also run `yarn biome check <file>`.

## 5. Hand over

Report the file, the ids, what the validator said, and any placeholders or missing checksums. Validation doesn't prove that a game installs or starts, so don't claim it does. Point to what is left:

- Test: **Add registry → Choose a JSON file** in the launcher, then the checklist in `docs/registry/publishing.md#test-it`.
- Publish: upload to an `https://` address and share it, or a link `launchleg://registries/add?url=<URL-encoded address>` (another brand uses its own scheme).
- To ship it inside a launcher of its own, use the `create-brand` skill.
