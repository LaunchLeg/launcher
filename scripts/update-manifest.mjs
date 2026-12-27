#!/usr/bin/env node
/**
 * Writes latest.json, the file installed launchers read to find an update,
 * for the installers of a release. The release workflow runs it.
 *
 *   node scripts/update-manifest.mjs <folder with installers and their .sig> [tag]
 *
 * The release's tag is v<version> unless given: "nightly" for nightly builds.
 *
 * Reads GITHUB_REPOSITORY, and BRAND_UPDATER_PUBKEY to make sure the
 * launchers being released will accept updates signed with this key.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readChangelog } from "./changelog.mjs";

// Tauri's updater looks for <system>-<processor>-<installer>. There is no
// entry without the installer on purpose: a launcher installed another way
// would fall back to it and be given a file it can't install.
const INSTALLERS = [
	[/\.exe$/, "windows", "nsis"],
	[/\.deb$/, "linux", "deb"],
	[/\.rpm$/, "linux", "rpm"],
	[/\.AppImage$/, "linux", "appimage"],
];

/**
 * The updater's name for what an installer is for.
 * @param {string} file
 */
const updateTarget = (file) => {
	const found = INSTALLERS.find(([pattern]) => pattern.test(file));
	if (!found) return undefined;
	const [, system, installer] = found;
	const arch = /[._-](arm64|aarch64)[.-]/.test(file)
		? "aarch64"
		: /[._-](x64|amd64|x86_64)[.-]/.test(file)
			? "x86_64"
			: undefined;
	if (!arch) throw new Error(`${file}: no processor in its name`);
	return `${system}-${arch}-${installer}`;
};

/**
 * The id of the key in a public key or signature, both as Tauri writes them:
 * a minisign file in base64, whose second line holds the algorithm (2 bytes),
 * the key's id (8 bytes) and the rest.
 * @param {string} text
 */
const keyId = (text) => {
	const line = Buffer.from(text, "base64").toString("utf8").split("\n")[1];
	const id = Buffer.from(line ?? "", "base64").subarray(2, 10);
	if (id.length !== 8) throw new Error("not a key or signature from Tauri");
	return id.toString("hex");
};

/**
 * @param {{ version: string, tag?: string, repository: string, pubkey: string, date: string,
 *   notes?: string, signatures: Record<string, string> }} release signatures by
 *   installer file, and what changed
 */
const updateManifest = ({
	version,
	tag = `v${version}`,
	repository,
	pubkey,
	date,
	notes,
	signatures,
}) => {
	/** @type {Record<string, { url: string, signature: string }>} */
	const platforms = {};
	for (const [file, signature] of Object.entries(signatures)) {
		const target = updateTarget(file);
		if (!target) throw new Error(`${file}: not an installer`);
		if (platforms[target]) throw new Error(`${target}: more than one file`);
		if (keyId(signature) !== keyId(pubkey))
			throw new Error(
				`${file}: signed with another key than UPDATER_PUBKEY, so no launcher would accept it`,
			);
		platforms[target] = {
			url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(file)}`,
			signature,
		};
	}
	if (!Object.keys(platforms).length) throw new Error("no signed installers");
	return { version, ...(notes && { notes }), pub_date: date, platforms };
};

const main = () => {
	const [dir, tag] = process.argv.slice(2);
	const repository = process.env.GITHUB_REPOSITORY;
	const pubkey = process.env.BRAND_UPDATER_PUBKEY;
	if (!dir || !repository || !pubkey)
		throw new Error(
			"needs a folder, GITHUB_REPOSITORY and BRAND_UPDATER_PUBKEY",
		);
	const files = fs.readdirSync(dir);
	/** @type {Record<string, string>} */
	const signatures = {};
	for (const file of files) {
		if (!updateTarget(file)) continue;
		if (!files.includes(`${file}.sig`)) throw new Error(`${file}: not signed`);
		signatures[file] = fs
			.readFileSync(path.join(dir, `${file}.sig`), "utf8")
			.trim();
	}
	const { version } = JSON.parse(
		fs.readFileSync(
			path.resolve(import.meta.dirname, "..", "package.json"),
			"utf8",
		),
	);
	const manifest = updateManifest({
		version,
		tag,
		repository,
		pubkey,
		date: new Date().toISOString(),
		// A nightly build's version is in no changelog
		notes: tag ? undefined : readChangelog(version),
		signatures,
	});
	fs.writeFileSync(
		path.join(dir, "latest.json"),
		`${JSON.stringify(manifest, null, 2)}\n`,
	);
	console.log(`latest.json: ${Object.keys(manifest.platforms).join(", ")}`);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	try {
		main();
	} catch (error) {
		console.error(
			`Update manifest: ${error instanceof Error ? error.message : error}`,
		);
		process.exit(1);
	}
}

export { updateManifest, updateTarget };
