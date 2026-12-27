import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { findApp, findVersion } from "#lib/library/renamed.js";

/** An app from the registries, by its id */
export const useApp = (appId: string | undefined) => {
	const { apps } = useRegistry();
	return appId ? apps.find((a) => a.id === appId) : undefined;
};

/**
 * Where to go from the page of a game or a version that isn't there: to its
 * own, when its registry gave it another id, or to the app list.
 */
export const useMovedTo = () => {
	const { apps } = useRegistry();
	return (appId: string, instanceId?: string) => {
		const app = findApp(apps, appId);
		if (!app) return "~/apps";
		const instance = instanceId && findVersion(app, instanceId);
		if (instance) return `~/apps/${app.id}/instances/${instance.version}`;
		return app.id === appId ? "~/apps" : `~/apps/${app.id}`;
	};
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
