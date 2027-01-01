# Publishing a registry

## Check it

One wrong field makes the launcher refuse the whole registry, so check it before
you upload. In a checkout of the launcher's code:

```sh
yarn registry-validate registry.json
```

It also takes the `https://` address of a hosted one. Each line says where the
problem is:

```text
registry.json:42: error: apps[0].instances[1].tasks[0].url: ...
```

- **Errors** have to be fixed.
- **Warnings** are likely mistakes: a missing checksum, a misspelt field, a file
  listed twice. The registry still works.

To find downloads, pictures and links that are gone, add `--links`:

```sh
yarn registry-validate registry.json --links
```

It asks every address in the file for its first byte, so nothing is downloaded. An
address that doesn't answer, or gives a web page instead of the file, is a dead
link. Sites that refuse scripts, as most file hosts do, are listed apart: open those
yourself. Steam, torrents and releases aren't checked.

The launcher can check the registry too, as you write: see
[Author mode](#author-mode).

## Test it

Add it with **Add registry → Choose a JSON file**, then:

- [ ] Install every version into an empty folder, on each system you offer.
- [ ] Press **Launch**. Does the game start?
- [ ] Run **Verify files**. With checksums, it should find nothing to download.
- [ ] Turn each mod on and off. Does the game still work after?
- [ ] For Steam downloads marked `anonymous`, sign out of Steam first.
- [ ] Look at **Settings → Instance → Preview changes** to see what patches do.

A registry from a file works like a hosted one, except that images need
`https://` addresses: the launcher may read only the file itself.

### Author mode

A registry added from a file has **Author mode** in **Launcher settings →
Registries**. While it is on, the launcher reads the file again each time you save
it, and lists the same errors and warnings as `yarn registry-validate`, each with
its line. The sidebar shows how many there are.

## Host it

Any `https://` server works: a website, a static host, or a raw file in a Git
repository. No CORS headers or special settings are needed. Files and images can
be on other servers.

Then add it by its address once, to be sure it works.

## Share it

Give players the address, or a link that opens the launcher and offers to add it:

```text
launchleg://registries/add?url=<the address, URL-encoded>
```

As a button on your website:

```html
<a href="launchleg://registries/add?url=https%3A%2F%2Fexample.com%2Fregistry.json">
	Add to LaunchLeg
</a>
```

A link needs an `https://` address. For another brand, use its scheme in place of
`launchleg`. To ship a launcher with your registry built in, see
[Branding](../branding/README.md).

To link to one game, add the registry's address to the game's link. Players who
have the game go straight to it, others are offered the registry first:

```text
launchleg://apps/<game>?registry=<the address, URL-encoded>
```

Chats often don't make `launchleg://` links clickable. This page opens them, and
offers the launcher to those who don't have it:

```text
https://launchleg.simonb50.xyz/open#apps/<game>?registry=<the address, URL-encoded>
```

Players get the same link from **Share...** in a game's right-click menu.

## Update it

Upload the new file. Players get it at the next refresh, within 10 minutes by
default while the launcher runs.

| You want to... | Do this |
| --- | --- |
| Release a new version next to the old one | Add an instance with a new `version` |
| Fix files in a version people have | Replace the file **and its checksum**. The new checksum is what tells players about the update. |
| Follow a project's releases | Use a [release download](downloads.md#release-release) without a tag |
| Follow a project's builds | Use an [actions download](downloads.md#github-actions-actions) |
| Stop showing a version | Add `"hidden": true`. Links to it still work. |
| Tell players something | Add a [notice](reference.md#notices) |
| Change an image | Replace it, at the same address or a new one |

**Don't change ids** or the `version` of an instance once they're out. The
launcher would treat it as something new. If you have to, list the old one in
[`renamedFrom`](reference.md#new-ids). A registry whose own `id` changes is
not refreshed any more: players see an error there and keep what they had.

## Good to know

- **No checksum, no update.** Without one, a new Steam `manifestId` or web file
  reaches players only when they verify the game. Releases, builds and
  requests are the exception: a new file counts as an update.
- **Archive passwords aren't secret.** Anyone can read them in the registry. They
  only keep hosts and scanners out.
- **Patches and scripts run again** after an update or a verify. Write scripts so
  that a second run does no harm.
- **Removing a patch from the registry** doesn't undo it for players who have it.
  **Verify files** brings the original files back.
- **Local files.** The launcher reads a registry added from a file again on each
  refresh. If you move the file, remove the registry and add it again.
