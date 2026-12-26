/**
 * The licences of everything the launcher ships: its Rust crates, its npm
 * packages and the native code some of them bring along. Most licences ask
 * for their text to go with the program, so scripts/tauri.mjs writes this file
 * for each build and puts it in the installers.
 *
 * `yarn licenses` writes it by itself, to src-tauri/THIRD-PARTY-LICENSES.txt.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** The file's name, in src-tauri/ and beside the installed program */
const LICENSES_FILE = "THIRD-PARTY-LICENSES.txt";

// Every system there are installers for, so each gets the same file
const TARGETS = [
	"x86_64-pc-windows-msvc",
	"x86_64-unknown-linux-gnu",
	"aarch64-unknown-linux-gnu",
];
// Development packages whose own code still ends up in the page
const BUNDLED_DEV = ["tailwindcss", "tailwindcss-animated"];

const LICENSE_NAME = /^(licen[cs]e|copying|notice|copyright|unlicense)/i;
const CODE = /\.(rs|c|h|cpp|hpp|js|mjs|ts|py|go|html)$/i;
// Folders with nothing that is shipped
const SKIPPED = new Set([
	".git",
	"benches",
	"examples",
	"node_modules",
	"target",
	"test",
	"tests",
]);

// Texts for packages published without one, in scripts/licenses/. The first
// that a package's licence names is used.
const STANDARD = [
	"MIT",
	"Apache-2.0",
	"BSD-3-Clause",
	"Zlib",
	"MPL-2.0",
	"Unlicense",
];
// Packages whose licence isn't a standard one, and isn't in the package
const OWN_TEXT = { "@remixicon/react": "remixicon" };

/**
 * @typedef {{
 *   name: string, version: string, license: string, url?: string,
 *   authors?: string[], texts: string[],
 * }} Package
 */

/**
 * The licence files in a package, also those of code vendored inside it
 * @param {string} dir
 * @returns {string[]}
 */
const licenseTexts = (dir) =>
	fs
		.readdirSync(dir, { withFileTypes: true })
		.sort((a, b) => (a.name < b.name ? -1 : 1))
		.flatMap((entry) => {
			const file = path.join(dir, entry.name);
			if (entry.isDirectory())
				return SKIPPED.has(entry.name) ? [] : licenseTexts(file);
			if (!LICENSE_NAME.test(entry.name) || CODE.test(entry.name)) return [];
			const text = fs.readFileSync(file, "utf8");
			return text.trim() ? [text] : [];
		});

/**
 * The text for a package that came without one
 * @param {Omit<Package, "texts">} pkg
 * @param {string} root
 */
const standardText = (pkg, root) => {
	const ids = pkg.license.split(/[^\w.-]+/);
	const name = OWN_TEXT[pkg.name] ?? STANDARD.find((id) => ids.includes(id));
	if (!name)
		throw new Error(
			`${pkg.name} ${pkg.version} (${pkg.license || "no licence"}) has no licence text: add one to scripts/licenses/ and scripts/licenses.mjs`,
		);
	const holders = pkg.authors?.length
		? pkg.authors.map((author) => author.replace(/\s*<.*?>/, "")).join(", ")
		: `the ${pkg.name} authors`;
	return fs
		.readFileSync(path.join(root, "scripts", "licenses", `${name}.txt`), "utf8")
		.replace(/<year> <(copyright holders|owner)>\.?/, () => holders);
};

/**
 * @param {Omit<Package, "texts">} pkg
 * @param {string} dir
 * @param {string} root
 * @returns {Package}
 */
const withTexts = (pkg, dir, root) => {
	const own = fs
		.readdirSync(dir)
		.some((name) => LICENSE_NAME.test(name) && !CODE.test(name));
	const texts = licenseTexts(dir);
	// Vendored code's licence doesn't cover the package around it
	return { ...pkg, texts: own ? texts : [standardText(pkg, root), ...texts] };
};

/**
 * The crates compiled into the program: no build scripts, macros or tests
 * @param {any} metadata what `cargo metadata` prints
 */
const shippedCrates = (metadata) => {
	const crates = new Map(metadata.packages.map((crate) => [crate.id, crate]));
	const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
	const seen = new Set([metadata.resolve.root]);
	for (const id of seen)
		for (const dep of nodes.get(id).deps) {
			const macro = crates
				.get(dep.pkg)
				.targets.some((target) => target.kind.includes("proc-macro"));
			if (!macro && dep.dep_kinds.some(({ kind }) => kind === null))
				seen.add(dep.pkg);
		}
	seen.delete(metadata.resolve.root);
	return [...seen].map((id) => crates.get(id));
};

/** @param {string} root */
const cratePackages = (root) => {
	const crates = new Map();
	for (const target of TARGETS) {
		const metadata = execFileSync(
			"cargo",
			[
				"metadata",
				"--format-version=1",
				"--locked",
				"--filter-platform",
				target,
			],
			{
				cwd: path.join(root, "src-tauri"),
				encoding: "utf8",
				maxBuffer: 2 ** 30,
				stdio: ["ignore", "pipe", "inherit"],
			},
		);
		for (const crate of shippedCrates(JSON.parse(metadata)))
			crates.set(crate.id, crate);
	}
	return [...crates.values()].map((crate) =>
		withTexts(
			{
				name: crate.name,
				version: crate.version,
				license: crate.license ?? "",
				url: crate.repository ?? `https://crates.io/crates/${crate.name}`,
				authors: crate.authors,
			},
			path.dirname(crate.manifest_path),
			root,
		),
	);
};

/**
 * The npm packages the page is built from
 * @param {string} root
 */
const npmPackages = (root) => {
	const read = (dir) =>
		JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
	// As Node finds them: in the nearest node_modules, going up
	const find = (name, from) => {
		for (let dir = from; ; dir = path.dirname(dir)) {
			const found = path.join(dir, "node_modules", name);
			if (fs.existsSync(path.join(found, "package.json"))) return found;
			if (dir === root || dir === path.dirname(dir))
				throw new Error(`${name} is not installed: run yarn install`);
		}
	};
	const dirs = new Set(
		[...Object.keys(read(root).dependencies), ...BUNDLED_DEV].map((name) =>
			find(name, root),
		),
	);
	for (const dir of dirs)
		for (const name of Object.keys(read(dir).dependencies ?? {}))
			dirs.add(find(name, dir));
	return [...dirs].map((dir) => {
		const { name, version, license, author } = read(dir);
		const holder = typeof author === "string" ? author : author?.name;
		return withTexts(
			{
				name,
				version,
				license: typeof license === "string" ? license : (license?.type ?? ""),
				url: `https://www.npmjs.com/package/${name}`,
				authors: holder ? [holder] : [],
			},
			dir,
			root,
		);
	});
};

/** The standard library, which is in every Rust program but in no list */
const rustLibrary = (root) => {
	const pkg = {
		name: "Rust standard library",
		version: "",
		license: "MIT OR Apache-2.0",
		url: "https://github.com/rust-lang/rust",
		authors: ["The Rust Project Contributors"],
	};
	return { ...pkg, texts: [standardText(pkg, root)] };
};

const LINE = "=".repeat(80);

/**
 * All packages, then each licence text once with the packages it is for
 * @param {Package[]} packages
 */
const licensesFile = (packages) => {
	const title = (pkg) => `${pkg.name} ${pkg.version}`.trim();
	const sorted = [...packages].sort((a, b) =>
		title(a).toLowerCase() < title(b).toLowerCase() ? -1 : 1,
	);
	/** @type {Map<string, { text: string, names: Set<string> }>} */
	const texts = new Map();
	for (const pkg of sorted)
		for (const text of pkg.texts) {
			// The same text is often only wrapped in another way
			const key = text.replace(/\s+/g, " ").trim();
			const known = texts.get(key) ?? {
				text: text
					.replace(/^\uFEFF/, "")
					.replace(/\r\n?/g, "\n")
					.replace(/^\n+|\s+$/g, ""),
				names: new Set(),
			};
			known.names.add(title(pkg));
			texts.set(key, known);
		}
	return `${[
		"This program includes the software listed here, under the licences that\nfollow the list. The addresses lead to its source code.",
		sorted
			.map(
				(pkg) => `${title(pkg)} (${pkg.license || "see below"})\n  ${pkg.url}`,
			)
			.join("\n"),
		...[...texts.values()].map(
			({ text, names }) =>
				`${LINE}\n${[...names].join(", ")}\n${LINE}\n\n${text}`,
		),
	].join("\n\n")}\n`;
};

/**
 * Writes the file for a build, and resolves to how many packages it lists
 * @param {string} root
 */
const writeLicenses = (root) => {
	const packages = [
		{
			name: "LaunchLeg",
			version: "",
			license: "MIT",
			url: "https://github.com/LaunchLeg/launcher",
			texts: [fs.readFileSync(path.join(root, "LICENSE"), "utf8")],
		},
		rustLibrary(root),
		...cratePackages(root),
		...npmPackages(root),
	];
	fs.writeFileSync(
		path.join(root, "src-tauri", LICENSES_FILE),
		licensesFile(packages),
	);
	return packages.length;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const count = writeLicenses(path.resolve(import.meta.dirname, ".."));
	console.log(`src-tauri/${LICENSES_FILE}: ${count} packages`);
}

export {
	LICENSES_FILE,
	licensesFile,
	npmPackages,
	shippedCrates,
	standardText,
	writeLicenses,
};
