# Your first registry

You'll make a registry with one game, try it in the launcher and put it online.
You need a text editor, and a zip with a game in it that's on the web.

## 1. Write the file

Save this as `registry.json`:

```json
{
	"id": "example",
	"name": "Example Games",
	"description": "Classic builds of My Game",
	"apps": [
		{
			"id": "example.mygame",
			"name": "My Game",
			"assets": {
				"logo": "https://example.com/mygame/icon.png",
				"card": "https://example.com/mygame/card.png",
				"background": "https://example.com/mygame/background.png"
			},
			"launch": { "executable": "MyGame.exe" },
			"instances": [
				{
					"version": "1.0",
					"tasks": [
						{
							"type": "download",
							"source": "https",
							"url": "https://example.com/mygame/mygame-1.0.zip",
							"extract": true
						}
					]
				}
			]
		}
	]
}
```

Now make it yours:

| Change | To |
| --- | --- |
| `"id": "example"` | A short name for your registry that nobody else uses |
| `"id": "example.mygame"` | Your registry's id, a dot, and a short name for the game |
| `assets` | Addresses of three images: a square icon, a wide tile and a big background |
| `executable` | The file that starts the game, as it's called inside the zip |
| `url` | The address of your zip |

Choose the ids with care: they [can't change later](README.md#good-to-know).

> **Is everything in your zip inside one folder?** Then write
> `"extract": { "stripRoot": true }`, so `MyGame.exe` lands at the top of the
> game's folder.

## 2. Try it

1. In the launcher, press **Add registry**, then **Choose a JSON file**, and pick
   your file. You can also paste its path.
2. Open your game, press **Install**, and then **Launch**.

Keep the file added while you work, and turn on **Author mode** for it in
**Launcher settings → Registries**. Each time you save, the launcher reads the
file again and shows what is wrong with it.

## 3. Get help from your editor

VS Code, WebStorm and others can complete fields and mark mistakes as you type.
Save a copy of [`registry.schema.json`](../../public/registry.schema.json) next to
your file, and add this as its first line:

```json
{
	"$schema": "./registry.schema.json"
}
```

## 4. Add another version

Add an entry to `instances`. Players can install both, side by side:

```json
"instances": [
	{
		"version": "2.0",
		"name": "Winter Update",
		"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/mygame/mygame-2.0.zip", "extract": true }]
	},
	{
		"version": "1.0",
		"tasks": [{ "type": "download", "source": "https", "url": "https://example.com/mygame/mygame-1.0.zip", "extract": true }]
	}
]
```

## 5. Add checksums

A checksum is a fingerprint of a file. With one, the launcher notices damaged
downloads, skips files that are already right, and can tell players about
updates. In a checkout of the launcher's code, this fills them in for you:

```sh
yarn registry-fill registry.json
```

[More about checksums](downloads.md#checksums).

## 6. Put it online

Upload `registry.json` to any `https://` address, such as your website or a raw
file in a Git repository. Then share the address, or a link that opens the
launcher:

```text
launchleg://registries/add?url=https%3A%2F%2Fexample.com%2Fregistry.json
```

Run through [Publishing](publishing.md) first: it has a short checklist.

## What next?

| You want to... | See |
| --- | --- |
| Offer old versions from Steam | [Old versions of a Steam game](examples.md#old-versions-of-a-steam-game) |
| Connect a game to your server | [A private server](examples.md#a-private-server) |
| Add mods | [A modded game](examples.md#a-modded-game) |
| Add a Linux build | [Windows and Linux builds](examples.md#windows-and-linux-builds) |
| Look up a field | [Reference](reference.md) |

This registry is also in [`docs/examples`](../examples/first-registry.json).
