import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	brandPublicFiles,
	loadBrandEnv,
	publicFile,
	resolveBrand,
	resolveTheme,
	rustBrandEnv,
	themeRoot,
} from "./brand.mjs";

const ICONS = ["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico"];
const IDENTITY =
	"BRAND_NAME='Acme Launcher'\nBRAND_IDENTIFIER=com.example.acme\n";

let root: string;
const write = (file: string, content = "") => {
	const full = path.join(root, file);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, content);
};
const load = () => {
	const env = loadBrandEnv("production", root);
	return { env, brand: resolveBrand(env, root) };
};

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "brand-"));
	for (const key of Object.keys(process.env))
		if (/^(BRAND_|VITE_THEME)/.test(key)) vi.stubEnv(key, undefined);
	vi.stubEnv("BRAND_ENV", "acme");
	write("public/launchleg/logo.svg");
	write("public/launchleg/registry.json", '{"id":"launchleg"}');
	write("public/registry.schema.json", "{}");
	write("src/themes/launchleg.css");
	for (const icon of ICONS) write(`src-tauri/icons/launchleg/${icon}`);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

test("nightly updates need the stable ones", () => {
	const nightly =
		"BRAND_UPDATER_NIGHTLY_ENDPOINT=https://acme.example/n.json\n";
	write("brands/acme/logo.svg");
	write("brands/acme/brand.env", IDENTITY + nightly);
	expect(load).toThrow("BRAND_UPDATER_NIGHTLY_ENDPOINT");

	write(
		"brands/acme/brand.env",
		`${IDENTITY}${nightly}BRAND_UPDATER_ENDPOINT=https://acme.example/s.json\nBRAND_UPDATER_PUBKEY=key\n`,
	);
	expect(load().brand.updater?.nightly).toBe("https://acme.example/n.json");
});

test("a brand folder's files are used by their usual names", () => {
	write("brands/acme/brand.env", IDENTITY);
	write("brands/acme/logo.svg");
	write("brands/acme/theme.css");
	write("brands/acme/artwork.psd");
	write("brands/acme/assets/card.webp");
	write(
		"brands/acme/registry.json",
		'{"id":"acme","image":"/acme/assets/card.webp"}',
	);
	for (const icon of ICONS) write(`brands/acme/icons/${icon}`);

	const { env, brand } = load();
	expect(brand).toMatchObject({
		name: "Acme Launcher",
		logo: "/acme/logo.svg",
		registry: "/acme/registry.json",
	});
	expect(brand.icons[0]).toBe("../brands/acme/icons/32x32.png");
	expect(resolveTheme(env, root)).toBe(
		path.join(root, "brands/acme/theme.css"),
	);
	expect(brandPublicFiles(brand, root)).toEqual([
		"acme/assets/card.webp",
		"acme/logo.svg",
		"acme/registry.json",
		"registry.schema.json",
	]);
	expect(publicFile(root, "/acme/logo.svg")).toBe(
		path.join(root, "brands/acme/logo.svg"),
	);
});

test("a brand folder without files keeps LaunchLeg's", () => {
	write("brands/acme/brand.env", IDENTITY);
	const { env, brand } = load();
	expect(brand.logo).toBe("/launchleg/logo.svg");
	expect(brand.registry).toBe("/launchleg/registry.json");
	expect(resolveTheme(env, root)).toBe(
		path.join(root, "src/themes/launchleg.css"),
	);
});

test("a brand without a short name or texts doesn't take LaunchLeg's", () => {
	write("brands/acme/brand.env", IDENTITY);
	expect(load().brand).toMatchObject({
		shortName: "Acme Launcher",
		publisher: "Acme Launcher",
		folder: "Acme Launcher",
		description: "Game launcher",
		longDescription: "Game launcher",
	});
});

test("paths in brand.env start at the brand's folder", () => {
	write(
		"brands/acme/brand.env",
		`${IDENTITY}BRAND_LOGO=art/mark.png\nBRAND_REGISTRY=https://example.com/registry.json\n`,
	);
	write("brands/acme/art/mark.png");
	write("brands/acme/registry.json", '{"id":"acme"}');
	expect(load().brand).toMatchObject({
		logo: "/acme/art/mark.png",
		registry: "https://example.com/registry.json",
	});

	write("brands/acme/brand.env", `${IDENTITY}BRAND_LOGO=../other/logo.svg\n`);
	expect(load).toThrow("outside the brand's folder");
});

test("the environment wins over brand.env, which wins over .env", () => {
	write(".env", "BRAND_SCHEME=fromenv\nBRAND_FOLDER=FromEnv\n");
	write("brands/acme/brand.env", `${IDENTITY}BRAND_SCHEME=acme\n`);
	vi.stubEnv("BRAND_NAME", "From CI");
	expect(load().brand).toMatchObject({
		name: "From CI",
		scheme: "acme",
		folder: "FromEnv",
	});
});

test("a brand file still works, and a folder goes before it", () => {
	write(".env.acme", `${IDENTITY}BRAND_SCHEME=oldacme\n`);
	expect(load().brand.scheme).toBe("oldacme");
	write("brands/acme/brand.env", `${IDENTITY}BRAND_SCHEME=acme\n`);
	expect(load().brand.scheme).toBe("acme");
});

test("an unknown brand is refused", () => {
	expect(load).toThrow("neither brands/acme/brand.env nor .env.acme exists");
});

test("a brand can refuse players' own themes and pictures", () => {
	write("brands/acme/brand.env", IDENTITY);
	expect(load().brand).toMatchObject({
		customTheme: true,
		customArtwork: true,
	});
	write(
		"brands/acme/brand.env",
		`${IDENTITY}BRAND_CUSTOM_THEME=false\nBRAND_CUSTOM_ARTWORK=false\n`,
	);
	expect(load().brand).toMatchObject({
		customTheme: false,
		customArtwork: false,
	});
	write("brands/acme/brand.env", `${IDENTITY}BRAND_CUSTOM_THEME=no\n`);
	expect(load).toThrow("BRAND_CUSTOM_THEME");
});

test("a brand can go without the cloud and hide its registry's address", () => {
	write("brands/acme/brand.env", IDENTITY);
	expect(load().brand).toMatchObject({ cloud: true, hideRegistryUrl: false });
	write(
		"brands/acme/brand.env",
		`${IDENTITY}BRAND_CLOUD=false\nBRAND_HIDE_REGISTRY_URL=true\n`,
	);
	expect(load().brand).toMatchObject({ cloud: false, hideRegistryUrl: true });
});

test("a brand can have a cloud of its own", () => {
	const set = (lines: string) =>
		write("brands/acme/brand.env", `${IDENTITY}${lines}\n`);
	set("");
	expect(load().brand.cloudUrl).toBe("");
	set("BRAND_CLOUD_URL=https://Cloud.acme.example/");
	expect(load().brand.cloudUrl).toBe("https://cloud.acme.example");
	expect(rustBrandEnv(load().brand)).toMatchObject({
		BRAND_CLOUD_URL: "https://cloud.acme.example",
	});
	// To try it out
	set("BRAND_CLOUD_URL=http://localhost:8790");
	expect(load().brand.cloudUrl).toBe("http://localhost:8790");
	for (const bad of [
		"http://cloud.acme.example",
		"cloud.acme.example",
		"https://cloud.acme.example/panel",
		"https://me@cloud.acme.example",
	]) {
		set(`BRAND_CLOUD_URL=${bad}`);
		expect(load, bad).toThrow("BRAND_CLOUD_URL");
	}
	set("BRAND_CLOUD_URL=https://cloud.acme.example\nBRAND_CLOUD=false");
	expect(load).toThrow("BRAND_CLOUD_URL");
});

test("only LaunchLeg's own links are shared through its page", () => {
	write("brands/acme/brand.env", `${IDENTITY}BRAND_SCHEME=acme\n`);
	expect(load().brand.sharePage).toBe("");
	write(
		"brands/acme/brand.env",
		`${IDENTITY}BRAND_SCHEME=acme\nBRAND_SHARE_PAGE=https://acme.example/open\n`,
	);
	expect(load().brand.sharePage).toBe("https://acme.example/open");
	write(
		"brands/acme/brand.env",
		`${IDENTITY}BRAND_SCHEME=acme\nBRAND_SHARE_PAGE=http://acme.example/open\n`,
	);
	expect(() => load()).toThrow("BRAND_SHARE_PAGE");
});

test("the loading screen gets the theme's own variables", () => {
	expect(
		themeRoot(`@import "font.css";
/* :root { --color-canvas: red; } */
:root {
	/* Backgrounds */
	--color-canvas: #111;
	--areas: "a b"
		"c d";
}
@media (width < 10rem) {
	:root {
		--color-canvas: #222;
	}
}
dialog {
	--color-line: #333;
}
:root {
	--color-spinner: #444;
}`),
	).toBe(
		':root { --color-canvas: #111; --areas: "a b" "c d"; --color-spinner: #444; }',
	);
	expect(themeRoot('@import "font.css";')).toBe("");
});
