# Discord pictures

The pictures in the players' Discord activity. Upload the files here to
LaunchLeg's Discord application, under **Rich Presence → Art
Assets**. An upload is named after its file.

To set up your own application, see
[Branding: Discord](../../docs/branding/reference.md#discord).

## Brand logos

Shown in the corner of a game's picture, and alone while no game runs. Named after
the brand's scheme, unless `BRAND_DISCORD_LOGO` says otherwise.

| File | Brand |
| --- | --- |
| `launchleg.png` | LaunchLeg |

## Games

Only needed for a game whose registry uses images inside the app, since Discord
can't load those. With an `https://` `icon` or `logo` in the registry, Discord
shows that and needs no file here.

The name is the game's id, with `_` for everything but letters and digits:
`example.game` becomes `example_game`.

**To add one,** save a square PNG or JPEG here (1024 × 1024 is best, 512 × 512 the
least) and upload it.
