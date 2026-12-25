import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";

/** An app from the registries, by its id */
export const useApp = (appId: string | undefined) => {
	const { apps } = useRegistry();
	return appId ? apps.find((a) => a.id === appId) : undefined;
};

/**
 * An instance as the registries describe it, its app, and its library entry
 * (undefined when it is not installed). The entry is read as the library has
 * it at this render; code that runs later, after an await, should read it
 * again with `getEntry`.
 */
export const useInstance = (
	appId: string | undefined,
	instanceId: string | undefined,
) => {
	const appData = useApp(appId);
	const { getEntry } = useLibrary();
	const instanceData = appData?.instances.find((v) => v.version === instanceId);
	const entry = appId && instanceId ? getEntry(appId, instanceId) : undefined;
	return { appData, instanceData, entry };
};
