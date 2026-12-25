import { instanceDownloads } from "#lib/instance/choices.js";
import type { Picks } from "#lib/tasks/resolve.js";
import type { InstanceDetails, Os } from "#schema/registry.js";

/** What the registry itself says of a version's size, before any download. */
interface KnownSize {
	bytes: number;
	// What it takes once installed, rather than what downloads
	onDisk: boolean;
}

/**
 * The size to show for a version that isn't installed: its own, else that of
 * its downloads when the registry gives all of them. The install dialog asks
 * the servers for the rest.
 */
const knownSize = (
	instance: InstanceDetails,
	os: Os | undefined,
	picks: Picks,
): KnownSize | undefined => {
	if (instance.size) return { bytes: instance.size, onDisk: true };
	if (!os) return undefined;
	const sizes = instanceDownloads(
		instance,
		instance.version,
		"",
		os,
		picks,
	).map(({ download }) => ("size" in download ? download.size : undefined));
	const bytes = sizes.reduce<number>((sum, size) => sum + (size ?? 0), 0);
	return bytes > 0 && sizes.every(Boolean)
		? { bytes, onDisk: false }
		: undefined;
};

export type { KnownSize };
export default knownSize;
