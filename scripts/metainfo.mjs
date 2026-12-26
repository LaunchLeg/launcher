/**
 * The AppStream metadata of the .deb and .rpm packages: what app stores such
 * as GNOME Software and KDE Discover name and describe the launcher by.
 * scripts/tauri.mjs writes it for the brand it builds.
 * https://www.freedesktop.org/software/appstream/docs/
 */

/** The file `yarn tauri` writes, in src-tauri/ */
const METAINFO_FILE = ".brand.metainfo.xml";
const HOMEPAGE = "https://github.com/LaunchLeg/launcher";

const ENTITIES = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
};
const escapeXml = (text) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

/** @param {{ identifier: string }} brand */
const metainfoPath = (brand) =>
	`/usr/share/metainfo/${brand.identifier}.metainfo.xml`;

/**
 * The stores take the icon from the desktop file, which Tauri names after
 * the app's full name.
 * @param {import("./brand.mjs").Brand} brand
 */
const metainfo = (brand) => {
	const developer = brand.identifier.split(".").slice(0, -1).join(".");
	// Other brands have no page of their own that the build knows of
	const homepage =
		brand.identifier === "app.launchleg.launcher"
			? `\n\t<url type="homepage">${HOMEPAGE}</url>`
			: "";
	return `<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
	<id>${escapeXml(brand.identifier)}</id>
	<metadata_license>CC0-1.0</metadata_license>
	<project_license>MIT</project_license>
	<name>${escapeXml(brand.name)}</name>
	<summary>${escapeXml(brand.description.replace(/\.$/, ""))}</summary>
	<description>
		<p>${escapeXml(brand.longDescription)}</p>
	</description>
	<developer id="${escapeXml(developer)}">
		<name>${escapeXml(brand.publisher)}</name>
	</developer>
	<launchable type="desktop-id">${escapeXml(brand.name)}.desktop</launchable>${homepage}
	<categories>
		<category>Game</category>
	</categories>
	<provides>
		<binary>${escapeXml(brand.binary)}</binary>
	</provides>
</component>
`;
};

export { METAINFO_FILE, metainfo, metainfoPath };
