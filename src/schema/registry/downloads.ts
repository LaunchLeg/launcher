import { z } from "zod";
import { osListSchema, relativePathSchema } from "./common.ts";

// Where an instance's files come from: Steam depots, https:// addresses,
// forge releases, addresses read from a JSON answer and torrents. See ../registry.ts.

const baseDownloadConfigSchema = z.object({
	type: z.literal("download"),
	source: z.string(),
	os: osListSchema.optional().meta({
		description:
			"The variant these files belong to. Not the machine: Linux running the Windows variant through Proton uses the Windows files. Without it the download is part of every variant.",
	}),
});

const SHA256_PATTERN = "^(sha256:)?[0-9a-fA-F]{64}$";

const checksumMapSchema = z.record(z.string(), z.string()).meta({
	description:
		"SHA-256 hashes by path from the instance directory (either slash)",
	additionalProperties: {
		type: "string",
		pattern: SHA256_PATTERN,
	},
	examples: [{ "bin/mod.dll": `sha256:${"0".repeat(64)}` }],
});

// One SHA-256 hash, or hashes by path from the instance directory: what a
// download's checksum is once its address is fetched
const checksumValueSchema = z.union([z.string(), checksumMapSchema]);
type ChecksumValue = z.infer<typeof checksumValueSchema>;

// For a download of one file: a hash, a map, or an address serving either
const fileChecksumSchema = z
	.union([
		z.string().meta({
			description:
				'A SHA-256 hash as hex, optionally prefixed "sha256:"; or an https:// address to fetch the checksum from',
			pattern: `${SHA256_PATTERN}|^https://`,
		}),
		checksumMapSchema,
	])
	.meta({
		id: "FileChecksum",
		title: "File checksum",
		description:
			"A SHA-256 hash, a map of hashes by path, or an https:// address serving either",
	});

// For a download of many files (Steam, torrents): a map, or an address
// serving one. A single hash has no single file to check.
const filesChecksumSchema = z
	.union([
		z
			.string()
			.regex(/^https:\/\//)
			.meta({
				description:
					"An https:// address serving a map of hashes (a JSON object or sha256sum output)",
				pattern: "^https://",
			}),
		checksumMapSchema,
	])
	.meta({
		id: "FilesChecksum",
		title: "Files checksum",
		description:
			"A map of SHA-256 hashes by path, or an https:// address serving one",
	});

// For downloads that bring many files (Steam, torrents): a map, or a URL
// that serves one
const filesChecksumDescription =
	"SHA-256 checksums of the files this download installs, as a map of hashes by path from the instance directory (either slash), or an https:// address serving one (a JSON object or sha256sum output). Only the entries inside the folder it installs into count. When every one of them is already on disk with its hash, the download is skipped (a Steam one without signing in to Steam, though the install dialog still signs in to show the download's size); after downloading, each is checked, and one with another hash fails the download. An installed instance whose recorded checksum differs has an update. List the files as downloaded, before any patch changes them. `yarn checksums` makes them.";

const steamDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z.literal("steam").meta({ description: "Files from Steam" }),
		appId: z.coerce.number().meta({
			description: "The Steam app the depot belongs to",
			// Coerced: a number or a string of digits
			type: ["integer", "string"],
			pattern: "^[0-9]+$",
			examples: [700330],
		}),
		depotId: z.coerce.number().meta({
			description: "The depot to download from",
			type: ["integer", "string"],
			pattern: "^[0-9]+$",
			examples: [700331],
		}),
		branch: z
			.string()
			.optional()
			.meta({
				description:
					'The branch the manifest belongs to. "public" when not set.',
				examples: ["public", "beta"],
			}),
		manifestId: z.string().meta({
			description:
				"The depot manifest to download: the depot as it was at one point. A string, since manifest ids are too large for JSON numbers.",
			pattern: "^[0-9]+$",
			examples: ["8324447856335036777"],
		}),
		files: z
			.array(z.string())
			.optional()
			.meta({
				description:
					'Only these files of the depot, in DepotDownloader\'s file list format. An entry is either a path from the depot\'s root, matched whole (any case, either slash; a folder name alone matches nothing), or "regex:" and a Rust regex. A regex is tested against the path with "/" slashes, is case-sensitive and is not anchored, so "regex:^bin/.*[.]dll$" picks the DLLs in bin. The whole depot when not set.',
				examples: [["Game.exe", "regex:^Game_Data/"]],
			}),
		path: relativePathSchema.optional().meta({
			description:
				"Folder inside the instance directory to install the files into. The instance directory itself when not set.",
		}),
		anonymous: z.boolean().optional().meta({
			description:
				"Steam lets anyone download this depot (free-to-play games and the like), so it downloads anonymously and needs no Steam sign-in. Without it the user signs in when the download is about to start.",
		}),
		checksum: filesChecksumSchema.optional().meta({
			description: filesChecksumDescription,
			examples: [
				{ "Game.exe": `sha256:${"0".repeat(64)}` },
				"https://example.com/releases/checksums.txt",
			],
		}),
		// `checksum` with its URL fetched and bad entries dropped (see
		// lib/download/checksums)
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.meta({
		id: "SteamDownload",
		title: "Steam download",
		description: "Files from a Steam depot, at one manifest",
	});
type SteamDownloadConfig = z.infer<typeof steamDownloadConfigSchema>;

const passwordSchema = z.string().meta({
	id: "ArchivePassword",
	title: "Archive password",
	description:
		"Password of an encrypted zip, RAR or 7z archive (zip: ZipCrypto or AES; RAR and 7z: contents and file names), used when extracting. Entries that are not encrypted ignore it. Anyone who has the registry can read it: it keeps hosts and scanners out of the archive, not users.",
	examples: ["game-files"],
});

/** How an archive is extracted. */
interface ExtractOptions {
	stripRoot?: boolean;
	keepArchive?: boolean;
	password?: string;
}

const extractOptionsSchema = z
	.object({
		stripRoot: z.boolean().optional().meta({
			description: "Drop the archive's single top-level folder",
		}),
		keepArchive: z.boolean().optional().meta({
			description:
				"Keep the archive next to what it extracted, under its own name, instead of deleting it: a RAR archive in parts keeps all its parts. When the archive holds a file of its own name, that file stays and the archive goes.",
		}),
		password: passwordSchema.optional(),
	})
	.meta({
		id: "ExtractOptions",
		title: "Extract options",
		description: "How the archive is extracted",
	});

// true, or the options; read as the options, which parse again the same
const extractSchema = (description: string) =>
	z
		.union([z.boolean(), extractOptionsSchema])
		.transform((extract): ExtractOptions | undefined =>
			extract === true ? {} : extract || undefined,
		)
		.optional()
		.meta({ description });

const EXTRACT =
	'Treat the file as a zip, RAR, 7z, .tar.gz or .tar.xz archive (told apart by its contents): extract it, then delete the archive. true, or the options: { "stripRoot": true, "keepArchive": true, "password": "..." }. A RAR or 7z archive split into parts lists the others in parts.';

// `parts` only make sense for an archive that is extracted
const partsNeedExtract = (dl: { parts?: unknown[]; extract?: object }) =>
	!dl.parts || !!dl.extract;
const PARTS_NEED_EXTRACT = { message: "parts need extract", path: ["parts"] };

// Another server's copy is only as good as the checksum both have to match
const mirrorsNeedChecksum = (dl: { mirrors?: unknown[]; checksum?: unknown }) =>
	!dl.mirrors || dl.checksum !== undefined;
const mirrorsOrParts = (dl: { mirrors?: unknown[]; parts?: unknown[] }) =>
	!dl.mirrors || !dl.parts;

const partUrlsSchema = z
	.array(z.url({ protocol: /^https$/ }).meta({ pattern: "^https://" }))
	.min(1)
	.max(998);

// For a download whose server may not say how big the file is: what the
// launcher falls back on when it can't find out itself
const fallbackSizeSchema = (who: string, parts: string) =>
	z
		.int()
		.positive()
		.optional()
		.meta({
			description: `What this downloads, in bytes (${parts}), shown before installing. Only a fallback: the launcher asks ${who} for the size itself, and uses this one when it gives none, so it never overrides a size the launcher found.`,
			examples: [734003200],
		});

const httpsDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z
			.literal("https")
			.meta({ description: "A file from an https:// address" }),
		url: z.url({ protocol: /^https$/ }).meta({
			description: "Where to download the file from",
			pattern: "^https://",
			examples: ["https://example.com/releases/mod-1.0.zip"],
		}),
		mirrors: z
			.array(z.url({ protocol: /^https$/ }).meta({ pattern: "^https://" }))
			.min(1)
			.optional()
			.meta({
				description:
					"Other addresses of the same file, tried in this order when url doesn't give it. Needs a checksum, which the file has to match wherever it came from, and doesn't go with parts. The file is named as url names it.",
				examples: [["https://mirror.example.net/mod-1.0.zip"]],
			}),
		path: relativePathSchema.optional().meta({
			description:
				'Where to put the file, in any folder inside the instance directory (missing folders are created). "bin/mod.dll" is that file, under that name; "BepInEx/plugins/" (ending with a slash) is that folder, under the URL\'s file name. The URL\'s file name in the instance directory when not set. With extract, the folder to extract into (the instance directory when not set).',
		}),
		extract: extractSchema(EXTRACT),
		size: fallbackSizeSchema("the server", "with parts, all of them together"),
		parts: partUrlsSchema.optional().meta({
			description:
				"With extract, for a RAR or 7z archive split into parts (.part1.rar, .part2.rar... or .rar, .r00... or .7z.001, .7z.002...): where to download the parts after the first, in order. url is the first. All of them are downloaded, then the archive is extracted from them and they are deleted.",
			examples: [
				[
					"https://example.com/game.part2.rar",
					"https://example.com/game.part3.rar",
				],
			],
		}),
		checksum: fileChecksumSchema.optional().meta({
			description:
				'SHA-256 checksum. A hash checks the downloaded file (with extract, the archive itself). A map of hashes by path from the instance directory: a plain download checks the entry for its own destination; with extract, every entry inside the folder it extracts into, so one map can serve all of an instance\'s downloads. An https:// address is fetched along with the registry and holds either of those: a JSON string or object, a plain hash, or sha256sum output ("<hash>  <path>" lines). A file already there with the right hash is not downloaded again, one that arrives with another hash fails the download, and an installed instance whose recorded checksum differs has an update. `yarn checksums` makes them.',
			examples: [
				`sha256:${"0".repeat(64)}`,
				"https://example.com/releases/checksums.json",
			],
		}),
		// `checksum` with its URL fetched and bad entries dropped (see
		// lib/download/checksums)
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.refine(partsNeedExtract, PARTS_NEED_EXTRACT)
	.refine(mirrorsNeedChecksum, {
		message: "mirrors need a checksum",
		path: ["mirrors"],
	})
	.refine(mirrorsOrParts, {
		message: "an archive in parts can't have mirrors",
		path: ["mirrors"],
	})
	.meta({
		id: "HttpsDownload",
		title: "HTTPS download",
		description: "One file from an https:// address",
	});
type HttpsDownloadConfig = z.infer<typeof httpsDownloadConfigSchema>;

const pageDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z.literal("page").meta({
			description:
				"A file behind a download page's button, on a file host such as VikingFile, FilesYard, Mocha, AkiraBox, DataVaults, Pixeldrain, FileKeeper, FileQ, Buzzheavier, DataNodes, Gofile or FileDitch",
		}),
		url: z.url({ protocol: /^https$/ }).meta({
			description:
				"The download page. It opens in a window of its own, where the user passes the host's check, if it has one, and clicks its download button: the file that starts is the one downloaded.",
			pattern: "^https://",
			examples: ["https://vikingfile.com/f/AbCdEf1234"],
		}),
		path: relativePathSchema.optional().meta({
			description:
				"Where to put the file, like an HTTPS download's path: \"bin/mod.dll\" is that file, under that name; \"BepInEx/plugins/\" (ending with a slash) is that folder, under the file's own name. With extract, the folder to extract into. The file's own name is read from the page's address (FileDitch), or the host is asked for it when the file is installed (VikingFile, FilesYard, Mocha, AkiraBox, DataVaults, Pixeldrain, FileKeeper, DataNodes, Buzzheavier, FileQ), or else it is the name the file comes with. A map of checksums names the file by where it goes.",
		}),
		extract: extractSchema(EXTRACT),
		size: fallbackSizeSchema(
			"the file host",
			"with parts, all of them together",
		),
		parts: partUrlsSchema.optional().meta({
			description:
				"With extract, for a RAR or 7z archive split into parts: the download pages of the parts after the first, in order. url is the first. Each one's page opens right after the first's, for the user to start its file there too; once all are downloaded the archive is extracted from them and they are deleted.",
			examples: [["https://vikingfile.com/f/GhIjKl5678"]],
		}),
		referer: z
			.url({ protocol: /^https$/ })
			.optional()
			.meta({
				description:
					"Sent as the Referer header with the file the user starts from the page (and its parts'), for a host that gives its files only to requests from a given page. None is sent when not set.",
				pattern: "^https://",
				examples: ["https://vikingfile.com/"],
			}),
		checksum: fileChecksumSchema.optional().meta({
			description:
				"SHA-256 checksum, as for an HTTPS download. Strongly advised: file hosts show ads, and only a checksum tells their downloads from the file. With one, a file already there with the right hash skips the page, and an installed instance has an update when the checksum changes; without one, verifying the files opens the page again.",
			examples: [`sha256:${"0".repeat(64)}`],
		}),
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.refine(partsNeedExtract, PARTS_NEED_EXTRACT)
	.meta({
		id: "PageDownload",
		title: "Download page",
		description:
			"One file from a file host's download page. The user opens the file from the page themselves, in a window the launcher opens: the launcher never passes a host's check or clicks its button for them.",
	});
type PageDownloadConfig = z.infer<typeof pageDownloadConfigSchema>;

const RELEASE_PROVIDERS = ["github", "gitea", "forgejo"] as const;

// What a release download picked when the registry was last fetched (see
// lib/download/release)
const releaseAssetSchema = z.object({
	name: z.string(),
	url: z.string(),
	size: z.number().optional(),
	// GitHub's "sha256:<hex>" for the asset, when it gives one
	digest: z.string().optional(),
});
type ReleaseAsset = z.infer<typeof releaseAssetSchema>;

const resolvedReleaseSchema = releaseAssetSchema.extend({
	tag: z.string(),
	// The files `parts` picked, in order. `size` is then all of theirs, when
	// the forge gave each one's.
	parts: z.array(releaseAssetSchema).optional(),
});
type ResolvedRelease = z.infer<typeof resolvedReleaseSchema>;

const repoSchema = z
	.string()
	.regex(/^[\w.-]+\/[\w.-]+$/)
	.refine((repo) => !repo.split("/").some((part) => /^\.+$/.test(part)), {
		message: 'Must be "owner/name"',
	})
	.meta({
		description: 'The repository, as "owner/name"',
		examples: ["BepInEx/BepInEx"],
	});

const releaseDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z.literal("release").meta({
			description: "A file attached to a release on GitHub, Gitea or Forgejo",
		}),
		provider: z.enum(RELEASE_PROVIDERS).optional().meta({
			description:
				'Where the repository is hosted. "github" when not set. Gitea and Forgejo (Codeberg among them) share one API, so either name works for both.',
		}),
		host: z
			.string()
			// https:// or no scheme at all
			.regex(/^(https:\/\/|(?![\w+.-]+:\/\/))[^\s/?#]+(\/[^\s?#]*)?$/)
			.optional()
			.meta({
				description:
					'The forge\'s address: a host name ("codeberg.org"), or an https:// address when it lives under a path ("https://example.com/git"). Required for Gitea and Forgejo. With GitHub it is a GitHub Enterprise server; github.com when not set. Only https is supported.',
				examples: ["codeberg.org", "https://git.example.com"],
			}),
		repo: repoSchema,
		release: z
			.string()
			.min(1)
			.optional()
			.meta({
				description:
					'Which release: "latest", or the tag of one. "latest" when not set. The latest release moves on when a new one is published: installed instances then have an update.',
				examples: ["latest", "v5.4.23.2"],
			}),
		prerelease: z.boolean().optional().meta({
			description:
				'With "latest", a pre-release counts as the latest too. Drafts never do.',
		}),
		older: z.boolean().optional().meta({
			description:
				'With "latest", when the latest release lacks file (or one of parts), take them from the newest of the last 30 releases that has them all. For projects whose releases sometimes come without a build for every system. Without it there is then nothing to download.',
		}),
		file: z
			.string()
			.min(1)
			.meta({
				description:
					'Which of the release\'s files: its name, matched whole in any case, or "regex:" and a Rust regex tested against the name. A regex is case-sensitive and not anchored, so "regex:^BepInEx_win_x64_.*[.]zip$" picks the 64-bit Windows zip whatever its version. When several files match, the first one the forge lists wins.',
				examples: ["mod.dll", "regex:^BepInEx_win_x64_.*[.]zip$"],
			}),
		path: relativePathSchema.optional().meta({
			description:
				'Where to put the file, like an HTTPS download\'s path: "bin/mod.dll" is that file, under that name; "BepInEx/plugins/" (ending with a slash) is that folder, under the file\'s own name. The file\'s own name in the instance directory when not set. With extract, the folder to extract into (the instance directory when not set).',
		}),
		extract: extractSchema(EXTRACT),
		parts: z
			.array(z.string().min(1))
			.min(1)
			.max(998)
			.optional()
			.meta({
				description:
					"With extract, for a RAR or 7z archive split into parts: the release's files that hold the parts after the first, in order, each picked like file. file is the first. All of them are downloaded, then the archive is extracted from them and they are deleted.",
				examples: [
					["regex:^Game[.]part2[.]rar$", "regex:^Game[.]part3[.]rar$"],
				],
			}),
		checksum: fileChecksumSchema.optional().meta({
			description:
				"SHA-256 checksum, as for an HTTPS download. Without it, the hash GitHub gives for the file is used when there is one. An installed instance has an update when the checksum changes, or, when there is none, when the file's download address does (a new release).",
			examples: ["https://example.com/releases/checksums.json"],
		}),
		updates: z.boolean().optional().meta({
			description:
				"false when a new release is no update by itself: an installed file stays until its files are verified or checksum, set here, changes. It still downloads when it was never installed. true when not set.",
		}),
		resolved: resolvedReleaseSchema.optional().meta({ internal: true }),
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.refine(partsNeedExtract, PARTS_NEED_EXTRACT)
	.meta({
		id: "ReleaseDownload",
		title: "Release download",
		description:
			"One file from a release on GitHub, Gitea or Forgejo, picked by name or regex from the latest release or a tagged one. The release is looked up whenever the registry is fetched.",
	});
type ReleaseDownloadConfig = z.infer<typeof releaseDownloadConfigSchema>;

// What an actions download picked when the registry was last fetched (see
// lib/download/actions)
const resolvedArtifactSchema = z.object({
	name: z.string(),
	url: z.string(),
	size: z.number(),
	// GitHub's "sha256:<hex>" for it: one without is never picked
	digest: z.string(),
	// The number of the build it is from
	run: z.number(),
});
type ResolvedArtifact = z.infer<typeof resolvedArtifactSchema>;

const actionsDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z.literal("actions").meta({
			description: "An artifact of a GitHub Actions build",
		}),
		repo: repoSchema,
		workflow: z
			.string()
			.regex(/^[\w.-]+$/)
			.meta({
				description:
					"The workflow that builds it: its file's name in .github/workflows",
				examples: ["build.yml"],
			}),
		branch: z
			.string()
			.min(1)
			.meta({
				description:
					"The branch to take builds of. Only builds of the repository's own branch count, started by a push, a schedule, by hand or by a release: never a pull request's.",
				examples: ["main"],
			}),
		artifact: z
			.string()
			.min(1)
			.meta({
				description:
					'Which of the build\'s artifacts: its name, matched whole in any case, or "regex:" and a Rust regex tested against the name (case-sensitive, not anchored). Taken from the newest of the last 3 successful builds that has it.',
				examples: ["app-windows", "regex:^app-windows-"],
			}),
		path: relativePathSchema.optional().meta({
			description:
				"Where to put the artifact, which is always a zip. With extract, the folder to extract it into (the instance directory when not set). Without, like an HTTPS download's path, under the artifact's name.",
		}),
		extract: extractSchema(EXTRACT),
		checksum: fileChecksumSchema.optional().meta({
			description:
				"SHA-256 checksum, as for an HTTPS download. Rarely needed: the hash GitHub gives for the artifact is used without it. An installed instance has an update when it changes, so with every new build.",
			examples: ["https://example.com/builds/checksums.json"],
		}),
		updates: z.boolean().optional().meta({
			description:
				"false when a new build is no update by itself: an installed file stays until its files are verified or checksum, set here, changes. It still downloads when it was never installed. true when not set.",
		}),
		resolved: resolvedArtifactSchema.optional().meta({ internal: true }),
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.meta({
		id: "ActionsDownload",
		title: "Actions download",
		description:
			"An artifact of a branch's newest successful GitHub Actions build, for projects that publish no releases. The build is looked up whenever the registry is fetched. The file comes through nightly.link, since GitHub gives artifacts only to signed-in users, and is checked against the hash GitHub gives. GitHub deletes artifacts after 90 days or less.",
	});
type ActionsDownloadConfig = z.infer<typeof actionsDownloadConfigSchema>;

const requestDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z.literal("request").meta({
			description:
				"A file whose address an https:// request answers with, in a JSON key",
		}),
		url: z.url({ protocol: /^https$/ }).meta({
			description:
				"Where to ask for the file's address: fetched with GET, answered with JSON",
			pattern: "^https://",
			examples: ["https://example.com/api/latest"],
		}),
		key: z
			.string()
			.min(1)
			.meta({
				description:
					'Where the answer holds the file\'s address: keys separated by ".", with a number picking from a list. "files.0.url" is the url of the first of files. The address is an https:// one, or one relative to url.',
				examples: ["url", "data.download.url", "files.0.url"],
			}),
		match: z
			.object({
				list: z
					.string()
					.min(1)
					.optional()
					.meta({
						description:
							"Where the answer holds the list, written like key. The answer itself when not set.",
						examples: ["assets", "data.files"],
					}),
				field: z
					.string()
					.min(1)
					.meta({
						description:
							"The key in each item to compare, written like key from the item",
						examples: ["name"],
					}),
				value: z
					.string()
					.min(1)
					.meta({
						description:
							'What the field has to be: a text matched whole in any case, or "regex:" and a Rust regex tested against it. A regex is case-sensitive and not anchored.',
						examples: ["regex:^App-Windows-.*[.]zip$"],
					}),
			})
			.optional()
			.meta({
				description:
					"Picks the file from a list in the answer by what it is called rather than by its place, for lists whose order changes. key, checksumKey and sizeKey are then read from the first item that matches.",
				examples: [
					{
						list: "assets",
						field: "name",
						value: "regex:^App-Windows-.*[.]zip$",
					},
				],
			}),
		checksumKey: z
			.string()
			.min(1)
			.optional()
			.meta({
				description:
					'Where the answer holds the file\'s SHA-256 hash, written like key: hex, optionally prefixed "sha256:". Used as the checksum when checksum is not set.',
				examples: ["sha256", "digest"],
			}),
		sizeKey: z
			.string()
			.min(1)
			.optional()
			.meta({
				description:
					"Where the answer holds the file's size in bytes, written like key. Without it the launcher asks the file's server.",
				examples: ["size"],
			}),
		path: relativePathSchema.optional().meta({
			description:
				'Where to put the file, like an HTTPS download\'s path: "bin/mod.dll" is that file, under that name; "BepInEx/plugins/" (ending with a slash) is that folder, under the file name of the address the answer gives. With extract, the folder to extract into (the instance directory when not set).',
		}),
		extract: extractSchema(EXTRACT),
		size: fallbackSizeSchema("the file's server", "the file"),
		checksum: fileChecksumSchema.optional().meta({
			description:
				"SHA-256 checksum, as for an HTTPS download. Without it, the hash at checksumKey is used when there is one. An installed instance has an update when the checksum changes, or, when there is none and updates is not false, when the address the answer gives does.",
			examples: ["https://example.com/releases/checksums.json"],
		}),
		updates: z.boolean().optional().meta({
			description:
				"false when a new address is no new version, as with links that expire: only a changed checksum is then an update, and the address is asked for again whenever the file downloads. true when not set.",
		}),
		// The address the answer gave when the registry was last fetched (see
		// lib/download/request)
		resolved: z.string().optional().meta({ internal: true }),
		// The hash ("sha256:<hex>") and size the answer gave with it
		resolvedDigest: z.string().optional().meta({ internal: true }),
		resolvedSize: z.number().optional().meta({ internal: true }),
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.meta({
		id: "RequestDownload",
		title: "Request download",
		description:
			"One file whose address comes from a JSON answer: url is fetched and the address read from its key, whenever the registry is fetched. The file then downloads like an HTTPS one.",
	});
type RequestDownloadConfig = z.infer<typeof requestDownloadConfigSchema>;

const isTorrentUrl = (url: string): boolean =>
	/^magnet:\?/i.test(url.trim()) || /^https:\/\/\S+$/i.test(url.trim());

const torrentDownloadConfigSchema = baseDownloadConfigSchema
	.extend({
		source: z
			.literal("torrent")
			.meta({ description: "Files shared over BitTorrent" }),
		url: z
			.string()
			.refine(isTorrentUrl, {
				message: "Must be a magnet: link or an https:// address",
			})
			.meta({
				description:
					"A magnet: link, or the https:// address of a .torrent file. Only BitTorrent v1 (btih) torrents are supported.",
				// isTorrentUrl, for editors
				pattern: "^\\s*(?:[mM][aA][gG][nN][eE][tT]:\\?|https://)",
				examples: [
					"magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Game",
					"https://example.com/releases/game-1.0.torrent",
				],
			}),
		files: z
			.array(z.string())
			.optional()
			.meta({
				description:
					'Only these files of the torrent, in the same format as a Steam download\'s files: a path from the torrent\'s root (inside its top-level folder) matched whole, any case and either slash, or "regex:" and a Rust regex tested against the path with "/" slashes. The whole torrent when not set. Torrents come in pieces that can span two files, so a left-out file next to a picked one can get part of its torrent content written into it.',
				examples: [["game.exe", "regex:^data/"]],
			}),
		size: z
			.int()
			.positive()
			.optional()
			.meta({
				description:
					"What this downloads, in bytes (with files, only those), shown before installing. Set it for a magnet: link: the launcher never asks peers for a size, since some networks don't allow torrents. Without it, a link's own xl= is used when there are no files, and the size is unknown otherwise. An https:// .torrent file gives its size itself.",
				examples: [48318382080],
			}),
		path: relativePathSchema.optional().meta({
			description:
				"Folder inside the instance directory to download into. The torrent's own top-level folder is not created: its contents go straight into this folder (the instance directory when not set).",
		}),
		extract: extractSchema(
			"Extract every zip, RAR and 7z archive (.zip, .rar, .7z) the torrent brings into the folder it is in, then delete the archive, with the options (keepArchive keeps them all, stripRoot drops each one's single top-level folder, password opens encrypted ones). A RAR or 7z archive split into parts (.part1.rar, .part2.rar... or .rar, .r00, .r01... or .7z.001, .7z.002...) is extracted from all of them, which have to be in the same folder. Verifying the files downloads the archives again, unless they are kept.",
		),
		checksum: filesChecksumSchema.optional().meta({
			description: `${filesChecksumDescription} With extract, list the extracted files, not the archives.`,
			examples: [
				{ "game.exe": `sha256:${"0".repeat(64)}` },
				"https://example.com/releases/checksums.txt",
			],
		}),
		resolvedChecksum: checksumValueSchema.optional().meta({ internal: true }),
		// The entries resolvedChecksum leaves out as files the player keeps
		// (see lib/download/checksums), for when one is missing
		keptChecksum: checksumMapSchema.optional().meta({ internal: true }),
	})
	.meta({
		id: "TorrentDownload",
		title: "Torrent download",
		description:
			"Files from a torrent, downloaded by the launcher's own torrent client. It shares pieces with other peers while downloading, unless the user turns that off, and seeds afterwards only if the user turns that on.",
	});
type TorrentDownloadConfig = z.infer<typeof torrentDownloadConfigSchema>;

const downloadConfigSchema = z
	.discriminatedUnion("source", [
		steamDownloadConfigSchema,
		httpsDownloadConfigSchema,
		pageDownloadConfigSchema,
		releaseDownloadConfigSchema,
		actionsDownloadConfigSchema,
		requestDownloadConfigSchema,
		torrentDownloadConfigSchema,
	])
	.meta({
		id: "Download",
		title: "Download",
		description:
			'Files to download: from Steam ("source": "steam"), an https:// address ("source": "https"), a file host\'s download page ("source": "page"), a GitHub, Gitea or Forgejo release ("source": "release"), a GitHub Actions build ("source": "actions"), an address read from a JSON answer ("source": "request") or a torrent ("source": "torrent")',
	});
type DownloadConfig = z.infer<typeof downloadConfigSchema>;

export type {
	ActionsDownloadConfig,
	ChecksumValue,
	DownloadConfig,
	ExtractOptions,
	HttpsDownloadConfig,
	PageDownloadConfig,
	ReleaseAsset,
	ReleaseDownloadConfig,
	RequestDownloadConfig,
	ResolvedArtifact,
	ResolvedRelease,
	SteamDownloadConfig,
	TorrentDownloadConfig,
};
export { checksumValueSchema, downloadConfigSchema, RELEASE_PROVIDERS };
