# Brand examples

Four kinds of launcher, each with a complete brand file. Copy the closest one to
`.env.<brand>` and change the values.

| You're making... | Example | Layout |
| --- | --- | --- |
| A launcher for one game with many old versions | [Version archive](#a-version-archive) | `versions` |
| The client of one game or server | [Single game](#a-single-game) | `game` |
| A launcher for a community with many games | [Community](#a-community-with-many-games) | `library` |
| LaunchLeg with your own details | [Private build](#a-private-build) | `library` |

The logos, icons and themes they name have to exist. See
[Make your own](README.md#make-your-own).

## A version archive

**A community keeps the old builds of one game playable.** The sidebar lists the
versions and nothing else. The registry is on their website, so a new version
needs no new launcher.

```sh
VITE_THEME=archive

BRAND_NAME='Arena Archive'
BRAND_SHORT_NAME=ArenaArchive
BRAND_PUBLISHER='Arena Community'
BRAND_DESCRIPTION='Every version of Arena'
BRAND_IDENTIFIER=com.example.arenaarchive
BRAND_SCHEME=arena

BRAND_LOGO=archive/logo.svg
BRAND_ICONS=src-tauri/icons/archive

# Games: only ours, straight from the website
BRAND_REGISTRY=https://example.com/arena/registry.json
BRAND_CUSTOM_REGISTRIES=false
BRAND_LAYOUT=versions

BRAND_UPDATER_ENDPOINT=https://updates.example.com/{{target}}-{{arch}}/{{current_version}}
BRAND_UPDATER_PUBKEY=<your public key>
BRAND_DISCORD_CLIENT_ID=none
```

A registry to go with it:
[Old versions of a Steam game](../registry/examples.md#old-versions-of-a-steam-game).

**Players can link to a version** from the community's website:
`arena://apps/classics.arena/instances/1.4`.

## A single game

**A private server ships its own client.** The game's page fills the window, with
no list to choose from. Players can't add mods or registries, so support stays
simple.

```sh
VITE_THEME=legends

BRAND_NAME='Legends Online'
BRAND_SHORT_NAME=Legends
BRAND_DESCRIPTION='The launcher for play.example.com'
BRAND_IDENTIFIER=com.example.legends
BRAND_SCHEME=legends

BRAND_LOGO=legends/logo.svg
BRAND_ICONS=src-tauri/icons/legends

BRAND_REGISTRY=https://example.com/legends/registry.json
BRAND_CUSTOM_REGISTRIES=false
BRAND_CUSTOM_MODS=false
BRAND_LAYOUT=game
BRAND_START_MAXIMIZED=false

BRAND_UPDATER_ENDPOINT=https://updates.example.com/{{target}}-{{arch}}/{{current_version}}
BRAND_UPDATER_PUBKEY=<your public key>
BRAND_DISCORD_CLIENT_ID=123456789012345678
BRAND_DISCORD_LOGO=legends
```

A registry to go with it:
[A private server](../registry/examples.md#a-private-server).

**The page fills the window only while the registry has one game with one
version.** Add a second version and it's laid out like `versions`, so that players
can reach both.

**The registry inside the app instead.** Without a server, put it in
`public/legends/registry.json`. Its images can be in the app too:

```sh
BRAND_REGISTRY=/legends/registry.json
```

```json
"assets": {
	"logo": "/legends/assets/icon.webp",
	"card": "/legends/assets/card.webp",
	"background": "/legends/assets/background.webp"
}
```

## A community with many games

**A modding group offers a dozen games,** and doesn't mind if members add other
registries. The launcher has a library, a page to browse, and collections.

```sh
VITE_THEME=modhub

BRAND_NAME='Mod Hub'
BRAND_IDENTIFIER=com.example.modhub
BRAND_SHORT_NAME=ModHub
BRAND_SCHEME=modhub

BRAND_LOGO=modhub/logo.svg
BRAND_ICONS=src-tauri/icons/modhub

# Our games come built in; players may add more
BRAND_REGISTRY=https://example.com/modhub/registry.json
BRAND_CUSTOM_REGISTRIES=true
BRAND_LAYOUT=library

# New mods every day: look for them every 5 minutes
BRAND_REGISTRY_REFRESH_MINUTES=5

BRAND_UPDATER_ENDPOINT=https://updates.example.com/{{target}}-{{arch}}/{{current_version}}
BRAND_UPDATER_PUBKEY=<your public key>
BRAND_DISCORD_CLIENT_ID=none
```

A registry to go with it:
[A modded game](../registry/examples.md#a-modded-game).

## A private build

**You want LaunchLeg as it is, with a few values of your own,** such as where
errors are reported. Set them in `.env`, without a brand file:

```sh
BRAND_ERROR_DSN=https://key@errors.example.com/1
BRAND_REGISTRY_REFRESH_MINUTES=60
```

As long as the name, short name and scheme stay, it keeps LaunchLeg's identity. It
then shares the settings of an installed LaunchLeg, so give a build you hand out
its own name and identifier.

---

## Switching brands while you work

Put the one you use most in `.env`, and any other on the command line:

```sh
# in .env
BRAND_ENV=acme
```

```sh
yarn tauri dev                      # acme
yarn tauri dev --brand arena        # arena, this once
```

A dev run has its own name ("Acme Launcher Dev"), folders and links
(`acme-dev://`), so it never touches an installed copy.

## Changing one value for one build

Variables in the environment win over every file. For a test build that uses
another registry:

```sh
BRAND_REGISTRY=https://staging.example.com/registry.json yarn tauri dev --brand acme
```

In PowerShell:

```powershell
$env:BRAND_REGISTRY = "https://staging.example.com/registry.json"
yarn tauri dev --brand acme
```
