import { PLATFORMS } from "#schema/registry.js";

type KnownPlatform = (typeof PLATFORMS)[number];

// Proper names, the same in every language
const PLATFORM_NAMES: Record<KnownPlatform, string> = {
	switch: "Nintendo Switch",
	"3ds": "Nintendo 3DS",
	nds: "Nintendo DS",
	wiiu: "Wii U",
	wii: "Wii",
	gamecube: "GameCube",
	n64: "Nintendo 64",
	snes: "Super Nintendo",
	nes: "NES",
	gba: "Game Boy Advance",
	gb: "Game Boy",
	ps1: "PlayStation",
	ps2: "PlayStation 2",
	ps3: "PlayStation 3",
	ps4: "PlayStation 4",
	ps5: "PlayStation 5",
	psp: "PSP",
	psvita: "PS Vita",
	xbox: "Xbox",
	xbox360: "Xbox 360",
	dos: "MS-DOS",
};

const isPc = (platform: string | undefined) =>
	!platform || platform.toLowerCase() === PC;

const isKnownPlatform = (value: string): value is KnownPlatform =>
	(PLATFORMS as readonly string[]).includes(value.toLowerCase());

/** What games without a platform are filtered by: those that run on a PC. */
const PC = "pc";

/** A platform's name: the known one's, else as written. */
const platformName = (platform: string) =>
	isKnownPlatform(platform)
		? PLATFORM_NAMES[platform.toLowerCase() as KnownPlatform]
		: isPc(platform)
			? "PC"
			: platform;

const samePlatform = (a: string | undefined, b: string) =>
	!!a && a.toLowerCase() === b.toLowerCase();

/** Whether an app is for the platform picked, PC included; "" is any. */
const isForPlatform = (platform: string | undefined, picked: string) =>
	!picked || (picked === PC ? isPc(platform) : samePlatform(platform, picked));

/**
 * The platforms to pick from for the apps: theirs, with PC first when some
 * are for one. None when all are for the same, with nothing to tell apart.
 */
const pickPlatforms = (apps: readonly { platform?: string }[]): string[] => {
	const platforms = listPlatforms(apps).filter((platform) => !isPc(platform));
	if (apps.some(({ platform }) => isPc(platform))) platforms.unshift(PC);
	return platforms.length > 1 ? platforms : [];
};

/**
 * The platforms of the apps, each once: known ones in the launcher's order,
 * then the others by name, as first written.
 */
const listPlatforms = (apps: readonly { platform?: string }[]): string[] => {
	const found: string[] = [];
	for (const { platform } of apps)
		if (platform && !found.some((listed) => samePlatform(listed, platform)))
			found.push(isKnownPlatform(platform) ? platform.toLowerCase() : platform);
	const rank = (platform: string) =>
		isKnownPlatform(platform)
			? PLATFORMS.indexOf(platform as KnownPlatform)
			: PLATFORMS.length;
	return found.sort(
		(a, b) =>
			rank(a) - rank(b) ||
			a.localeCompare(b, undefined, { sensitivity: "base" }),
	);
};

export {
	isForPlatform,
	isKnownPlatform,
	listPlatforms,
	PC,
	pickPlatforms,
	platformName,
	samePlatform,
};
