# Releasing

- [Build installers](#build-installers)
- [Set the version](#set-the-version)
- [Licences](#licences)
- [Signing for Windows](#signing-for-windows)
- [Publishing](#publishing)
- [Nightly builds](#nightly-builds)

## Build installers

```sh
yarn tauri build                 # LaunchLeg
yarn tauri build --brand acme    # the brand in brands/acme/
```

They land in `src-tauri/target/release/bundle`: an `.exe` on Windows, and a `.deb`,
an `.rpm` and an `.AppImage` on Linux. Each system builds its own. For Arch
Linux, add `--bundles pacman`: it writes a `PKGBUILD` for `makepkg`.

- **For a release,** set `STRIP_OTHER_BRANDS=true`. See
  [Other brands' files](../branding/reference.md#other-brands-files).
- **A brand with updates** needs its private key. See
  [Updates](../branding/reference.md#updates).
- **Source maps** are uploaded to Sentry when `SENTRY_AUTH` is set. Leave it empty
  for test builds.

## Set the version

Change it in all three, then run `yarn versions-check`:

- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`

In [CHANGELOG.md](../../CHANGELOG.md), rename **Unreleased** to the version. That
section becomes the release's notes and the launcher's **What's new**, and **Release**
stops at once without it. Add what players will notice to **Unreleased** along with
the change itself.

Start the section with a sentence or two on what the version is about. The release's
notes add the rest by themselves (`scripts/release-notes.mjs`): which file to download,
and a link to all commits since the last release. The link works once the release is
published.

## Licences

Installers put `THIRD-PARTY-LICENSES.txt` beside the launcher's files (on Linux in
its folder under `/usr/lib`), with the licences of its crates, npm packages, fonts
and icons. `yarn tauri build` writes it by itself, and `yarn licenses` does it
without a build.

It fails on a package that comes without a licence text and has a licence it doesn't
know. Read that licence, then add its text to `scripts/licenses/` and its name to
`scripts/licenses.mjs`.

## Signing for Windows

Without a signature, Windows warns about an unknown publisher. Signing is optional,
and has nothing to do with the key for updates. A build signs the app and its
installer when one of these is in the **environment** (not in `.env`):

| You have | Set |
| --- | --- |
| A cloud signing service | `WINDOWS_SIGN_COMMAND`: a command that signs one file, with `%1` for the file |
| A certificate on a USB token or card | `WINDOWS_CERTIFICATE_THUMBPRINT`: its SHA-1 thumbprint in the Windows certificate store. `WINDOWS_TIMESTAMP_URL` sets another timestamp server than DigiCert's. |

**Example: Microsoft's Artifact Signing** (formerly Trusted Signing). Create an
account, a certificate profile, and an app registration that may sign with it.
Install `artifact-signing-cli`, set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
`AZURE_CLIENT_SECRET`, and then:

```sh
WINDOWS_SIGN_COMMAND="artifact-signing-cli -e <endpoint> -a <account> -c <profile> -d <app name> %1"
```

- Never put a password in `WINDOWS_SIGN_COMMAND`: it's written to a file while
  building.
- A certificate on a token needs a build machine of your own that has it.
- SmartScreen may go on warning until enough people have run your installer.

**For the release workflow,** add `WINDOWS_SIGN_COMMAND` and the `AZURE_` values as
repository secrets with the same names. GitHub's runners don't have the signing
tool, so also add a step to `release.yaml` that installs it before the build.

## Publishing

Releases are made on GitHub, and launchers update from there. Nothing runs on a
push: you start everything but the nightly builds on the repository's **Actions**
page.

| Workflow | What it does |
| --- | --- |
| [Checks](../../.github/workflows/checks.yaml) | Tests the page and the backend, on Windows and on Linux for x64 and ARM |
| [Release](../../.github/workflows/release.yaml) | Runs the checks, builds the installers and makes a GitHub release |
| [Nightly](../../.github/workflows/nightly.yaml) | The same every night, for the [nightly channel](#nightly-builds) |

### Once, before the first release

1. **Make the key for updates.** Keep the private key and its password somewhere
   safe: without them you can't update the launchers that are out.

   ```sh
   yarn tauri signer generate -w <a file outside the repository>
   ```

2. **Add it to the repository,** under **Settings → Secrets and variables →
   Actions**:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `UPDATER_PUBKEY` | Variable | What's in the `.pub` file |
   | `TAURI_SIGNING_PRIVATE_KEY` | Secret | What's in the other file |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secret | The key's password |

3. **Make the repository public.** Launchers download updates without signing in,
   so they can't from a private one.

### Each release

1. [Set the version](#set-the-version) and push it.
2. Run **Release**. It leaves a draft unless you untick that.
3. Go through [Before a release](release-checks.md) with the draft's installers.
4. Check the notes and press **Publish release**. Launchers find the update within
   a few hours, or when they start.

A **pre-release** is only for people who download it: launchers don't update to it.
A run that fails leaves no release for players, so fix it and run it again. Delete
a leftover draft first.

### What a release has

| File | For |
| --- | --- |
| `_x64-setup.exe` | Windows |
| `.deb`, `.rpm`, `.AppImage` | Linux, each for x64 and ARM |
| `.pkg.tar.zst` | Arch Linux, x64 |
| `PKGBUILD`, `.tar.gz` | The [AUR](https://wiki.archlinux.org/title/AUR_submission_guidelines): the `PKGBUILD` can go there as it is, and downloads the archive from the release |
| `latest.json` | The launcher, to find updates |

- **All but the Arch package update themselves.** Tauri can't install those, so
  that build says it can't check for updates.
- **Linux builds are made on the oldest Ubuntu GitHub has,** because a program
  doesn't run on a system with an older glibc than the one it was built on.
- **To check a file** came from this workflow, run
  `gh attestation verify <file> --repo LaunchLeg/launcher`.
- **Actions** are pinned to commits, with the version in a comment. To update one,
  look up its new tag's commit. Use the line that ends in `^{}` if there is one:

  ```sh
  git ls-remote --tags https://github.com/<owner>/<action>
  ```

## Nightly builds

**Nightly** runs at 2:17 UTC. When there are commits since the last build, it runs the
checks, builds the installers and puts them in the `nightly` pre-release, in place of
the last ones. Started by hand, it always builds. It uses the same key as releases.

- **Who gets them:** launchers set to **Nightly** in the settings. They get stable
  releases too, once newer. The first release with the setting has to be out before
  anyone can choose it.
- **The version** is the next patch with the day, like `1.0.1-nightly.20260131`: newer
  than 1.0.0 and older than 1.0.1. `scripts/nightly.mjs` sets it in the build only, so
  a second build on the same day has the same version, and launchers skip it.
- **What's new** shows the **Unreleased** section of the changelog as the build's own.
- **No Arch package,** which can't update itself.
- **GitHub turns the schedule off** after 60 days without activity in the repository.
  Turn it on again on the workflow's page.
- **To stop a bad build,** delete `latest.json` from the `nightly` release. The next
  build puts it back.
