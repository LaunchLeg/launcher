import { useEffect, useState } from "react";
import { useLibrary } from "#components/providers/library.js";
import { useDiskSpace } from "#lib/core/hooks.js";
import { freedSpace, replacedEntries } from "#lib/instance/uninstall.js";
import type { AppDetails } from "#schema/registry.js";

/**
 * The room there is for an instance in its folder, with the versions it
 * replaces and what they free.
 */
const useInstallSpace = (
	appData: AppDetails,
	instanceId: string,
	instanceDir: string | undefined,
) => {
	const library = useLibrary();
	const freeSpace = useDiskSpace(instanceDir);
	// The installed versions an app with singleInstance removes before this
	// one goes in, and the room that makes on its disk
	const replaced = replacedEntries(appData, library.entries, instanceId);
	const replacedDirs = replaced.map((entry) => entry.installPath);
	const replacedKey = replacedDirs.join("\n");
	const [freedBytes, setFreedBytes] = useState(0);
	useEffect(() => {
		setFreedBytes(0);
		if (!replacedKey || !instanceDir) return;
		let stale = false;
		freedSpace(replacedKey.split("\n"), instanceDir)
			.then((freed) => {
				if (!stale) setFreedBytes(freed);
			})
			.catch((err) => console.warn("Measuring the old version failed:", err));
		return () => {
			stale = true;
		};
	}, [replacedKey, instanceDir]);
	const diskSpace =
		freeSpace && freedBytes
			? { ...freeSpace, availableBytes: freeSpace.availableBytes + freedBytes }
			: freeSpace;

	return { replaced, freedBytes, diskSpace };
};

type InstallSpace = ReturnType<typeof useInstallSpace>;

export type { InstallSpace };
export default useInstallSpace;
