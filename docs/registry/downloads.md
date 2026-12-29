# Downloads

A download is a task with `"type": "download"` and a `source`:

| `source` | Brings | Good for |
| --- | --- | --- |
| [`https`](#web-address-https) | A file from an address | Files on your own server |
| [`steam`](#steam-steam) | A depot at an exact build | Old versions of Steam games |
| [`release`](#release-release) | A file from a GitHub, Gitea or Forgejo release | Mods and open-source tools |
| [`actions`](#github-actions-actions) | The newest GitHub Actions build of a branch | Projects without releases |
| [`request`](#request-request) | A file whose address an API gives | Your own build server |
| [`torrent`](#torrent-torrent) | Files from a torrent | Big files without hosting costs |
| [`page`](#download-page-page) | A file behind a file host's button | Hosts without direct links |

Then: [archives](#archives) · [checksums](#checksums)

Every download can have an `os` ([systems](reference.md#systems)) and a
`checksum`. Fields in **bold** are required.

## Web address: `https`

```json
{ "type": "download", "source": "https", "url": "https://example.com/mod.dll", "path": "BepInEx/plugins/" }
```

| Field | |
| --- | --- |
| **`url`** | An `https://` address |
| `mirrors` | Other addresses of the same file. See below. |
| `path` | Where it goes. See below. |
| `extract`, `parts` | See [Archives](#archives) |
| `size` | Bytes, with `parts` all of them together. Only a fallback: the launcher asks the server first, and uses this when it gives none. |

**`path` works the same for `https`, `page`, `release`, `actions` and `request`:**

| `path` | Result |
| --- | --- |
| not set | The version's folder, under the file's own name |
| `plugins/` (ends with a slash) | That folder, under the file's own name |
| `plugins/new-name.dll` | Exactly that file |
| any, with `extract` | The folder to unpack into |

**`mirrors`** are tried in order when `url` doesn't give the file, or gives a wrong
one:

```json
{
	"type": "download",
	"source": "https",
	"url": "https://example.com/mygame.zip",
	"mirrors": ["https://mirror.example.net/mygame.zip"],
	"checksum": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
	"extract": true
}
```

They need a `checksum`, so that every server has to give the same file: without one
the registry is refused. The file keeps the name it has in `url`. Archives in
`parts` can't have mirrors. To let players pick a server instead, use a
[choice](reference.md#choice).

Files of 64 MB or more use several connections, and continue where they stopped,
if the server supports ranges.

If the site shows a Cloudflare "are you human" page, the launcher opens it in a
window for the player to pass.

## Steam: `steam`

```json
{ "type": "download", "source": "steam", "appId": 480, "depotId": 481, "manifestId": "3183503801510301321" }
```

| Field | |
| --- | --- |
| **`appId`**, **`depotId`** | Numbers. [How to find them](examples.md#old-versions-of-a-steam-game) |
| **`manifestId`** | The exact build. **In quotes**, because it's too big for a JSON number. |
| `branch` | The branch it's from. `public` when not set. |
| `files` | Only these files, as a [file list](reference.md#paths-and-file-lists) |
| `path` | The folder to install into |
| `anonymous` | `true` if Steam lets anyone download the depot. Otherwise players sign in with an account that owns the game. |

## Release: `release`

```json
{
	"type": "download",
	"source": "release",
	"repo": "BepInEx/BepInEx",
	"release": "v5.4.23.2",
	"file": "regex:^BepInEx_win_x64_.*[.]zip$",
	"extract": true
}
```

| Field | |
| --- | --- |
| **`repo`** | `owner/name` |
| **`file`** | The file's name, or `regex:` and a pattern. The first match wins. |
| `release` | A tag. The latest release when not set, so a new one becomes an update by itself. |
| `prerelease` | `true` counts pre-releases as the latest too |
| `older` | `true` takes the file from the newest of the last 30 releases that has it, when the latest doesn't. For projects whose releases sometimes miss a build. |
| `provider` | `github` (the default), `gitea` or `forgejo` |
| `host` | Needed for Gitea and Forgejo, such as `codeberg.org`. For GitHub, an Enterprise server. |
| `updates` | `false` if a new release shouldn't be an update. See [below](#quiet-updates). |
| `path`, `extract`, `parts` | As for `https`. Entries of `parts` are picked like `file`. |

Without a `checksum`, the one GitHub publishes for the file is used if there is
one.

## GitHub Actions: `actions`

```json
{
	"type": "download",
	"source": "actions",
	"repo": "example/my-game",
	"workflow": "build.yml",
	"branch": "main",
	"artifact": "regex:^my-game-windows",
	"extract": true
}
```

| Field | |
| --- | --- |
| **`repo`** | `owner/name`, on github.com |
| **`workflow`** | The workflow's file name in `.github/workflows` |
| **`branch`** | The branch to take builds of |
| **`artifact`** | The artifact's name, or `regex:` and a pattern. Taken from the newest of the last 3 successful builds that has it. |
| `updates` | `false` if a new build shouldn't be an update. See [below](#quiet-updates). |
| `path`, `extract` | As for `https`. An artifact is always a zip, so you usually want `extract`. |

Every new build is an update. If the project publishes releases, prefer
[`release`](#release-release).

- Builds of pull requests never count, as anyone can open one.
- GitHub gives artifacts only to people who sign in, so the file comes through
  [nightly.link](https://nightly.link), a service GitHub doesn't run. The
  launcher checks it against the hash GitHub gives, and never takes an artifact
  without one.
- GitHub deletes artifacts after 90 days or sooner. A project without newer
  builds then has nothing to download.

### Quiet updates

`"updates": false` on a `release` or `actions` download keeps a new release or build
from being an update. Use it for a side file that changes daily, such as a nightly
build next to the main program.

- The installed file stays until the player verifies the files, which brings the
  newest one.
- It still downloads if it was never installed.
- With a `checksum` in the registry, a new checksum is an update all the same.

## Request: `request`

The launcher asks `url`, reads the file's address from the JSON answer, and
downloads it. [Example](examples.md#an-api-that-knows-the-newest-file)

| Field | |
| --- | --- |
| **`url`** | The `https://` address to ask |
| **`key`** | Where the address is in the answer: names and positions with dots, such as `files.0.url` |
| `match` | Picks the file from a list by name instead of position: `list` (where the list is), `field` (what to compare) and `value` (a text, or `regex:` and a pattern). The first match wins, and the keys are read from it. |
| `checksumKey` | Where the file's SHA-256 hash is. Used when there is no `checksum`. |
| `sizeKey` | Where the file's size in bytes is |
| `updates` | `false` if a new address doesn't mean a new file, as with links that expire. Then only a new checksum is an update. |
| `path`, `extract` | As for `https` |
| `size` | Bytes. Only a fallback: the launcher asks the file's server first, and uses this when it gives none. |

## Torrent: `torrent`

```json
{
	"type": "download",
	"source": "torrent",
	"url": "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Game",
	"size": 48318382080
}
```

| Field | |
| --- | --- |
| **`url`** | A `magnet:` link, or the `https://` address of a `.torrent` file. BitTorrent v1 only. |
| `size` | The download's size in bytes. Set it for magnet links, or players won't see a size. |
| `files` | Only these files, by their path inside the torrent's top folder |
| `path` | The folder to download into. The torrent's own top folder is left out. |
| `extract` | Unpacks every archive in the torrent |

Players' IP addresses are visible to others who share the torrent. The launcher
explains this before the first one.

## Download page: `page`

For file hosts where people have to press a button. The page opens in a window,
the player clicks the download, and the launcher takes it from there.

```json
{
	"type": "download",
	"source": "page",
	"url": "https://vikingfile.com/f/AbCdEf1234",
	"extract": true,
	"checksum": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
}
```

| Field | |
| --- | --- |
| **`url`** | The page |
| `path`, `extract` | As for `https` |
| `parts` | The pages of the archive's other parts |
| `size` | Bytes, with `parts` all of them together. Only a fallback, for hosts that don't give the size (Gofile, FileDitch, unknown ones). |
| `referer` | Sent along with the download, for hosts that insist on it |
| `checksum` | **Always add one.** Ads can start downloads of their own, and this tells them from your file. |

**Known hosts.** Their ads are mostly blocked, and the name and size are read in
advance where the host gives them:

| Host | Name and size |
| --- | --- |
| VikingFile, Mocha, Pixeldrain | Yes |
| FilesYard, AkiraBox, DataVaults, FileKeeper, DataNodes, Buzzheavier, FileQ | Yes, with the size rounded |
| FileDitch | Name only |
| Gofile | No |

Other hosts work too. Most of their ads are blocked as well: their pages load only
their own scripts, common libraries and checks. If that breaks a page, closing its
window and trying again opens it with everything. When the name isn't known in advance and you use a map of
checksums, give the file's name in `path`.

**Pitfalls:**

- **Gofile** links open a folder. Share each file under a link of its own.
- **AkiraBox** changes the address in the browser. Use the link you were given,
  not the one in the address bar.
- **FileDitch** links must be `page` downloads: as `https` you would get its
  browser check instead of the file.

## Archives

`extract` unpacks a zip, RAR, 7z, `.tar.gz` or `.tar.xz` file and then deletes
it. Use `true`, or an
object:

| Option | |
| --- | --- |
| `stripRoot` | Leaves out the archive's single top folder |
| `password` | Opens an encrypted archive. Anyone can read it in the registry. |
| `keepArchive` | Keeps the archive next to the files |

```json
"extract": { "stripRoot": true, "password": "game-files" }
```

**Archives in parts** (RAR or 7z) are one download: the first part in `url` or
`file`, the rest in `parts`, in order.
[Example](examples.md#a-big-archive-in-parts) Torrents find the parts by
themselves.

An archive with a path that leads outside the folder is refused as a whole. So
is one with symbolic links, except a `.tar.gz` or `.tar.xz` on Linux whose links
stay inside the instance's folder. Torrents unpack only zip, RAR and 7z.

## Checksums

A checksum is a file's SHA-256 hash. With one, the launcher:

- refuses a damaged or wrong download
- skips files that are already right
- repairs files with **Verify files**
- **offers an update when the checksum in the registry changes**

There are three ways to write it:

| Form | Example | Use it for |
| --- | --- | --- |
| A hash | `"sha256:ab12..."` | One file or archive. Not for `steam` and `torrent`. |
| A map | `{ "bin/game.dll": "sha256:ab12..." }` | The files on disk, so they can be repaired one by one |
| An address | `"https://example.com/checksums.json"` | Either of those, in a file you can update apart from the registry. `sha256sum` output works too. |

**Which one for an archive?** With a hash, the launcher remembers what the archive
unpacked. Verifying downloads nothing while all of it is as it came, but if one file
is missing or was changed, by a patch too, the whole archive comes again. Archives
in parts always do. A map also tells the files of an install made elsewhere, and
which ones an update leaves as they are. Prefer a map for big games.

### Making them

These run in a checkout of the launcher's code:

```sh
# Fill in the hash of every https download in a registry
yarn registry-fill registry.json

# See what it would write, or do only one version
yarn registry-fill registry.json --dry-run
yarn registry-fill registry.json --only 1.0

# The hash of one file
yarn checksums mygame.exe

# A map of a folder: the game as installed, before any patches
yarn checksums ./installed --out checksums.json

# The same, for files that unpack into BepInEx/
yarn checksums ./unpacked --prefix BepInEx --out checksums.json
```

`registry-fill` leaves maps, addresses and other sources alone. It also skips mods
with `"when": "launch"` that have no checksum, since those files are meant to
change.

### Rules for maps

- Paths start at the version's folder, whatever the download's `path` is.
- A download checks the entries inside the folder it installs into. **If several
  downloads share a folder, give each a map of only its own files.**
- List every file you want **Verify files** to check.
- Hash files as they're downloaded, before patches change them.
