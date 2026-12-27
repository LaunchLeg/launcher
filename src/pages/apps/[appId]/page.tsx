import { Redirect, useParams } from "wouter";
import { useApp, useMovedTo } from "#components/providers/instance.js";
import { useRegistry } from "#components/providers/registry.js";
import { openingInstance } from "#lib/instance/variants.js";

const AppInfo = () => {
	const { appId } = useParams();
	const { loading } = useRegistry();
	const appData = useApp(appId);
	const movedTo = useMovedTo();

	if (!appId) return <Redirect to="~/apps" />;
	if (loading) return null;
	if (!appData) return <Redirect to={movedTo(appId)} />;

	// Open on an instance this machine can run, if the app has one
	const instance = openingInstance(appData);
	if (!instance) return <Redirect to="~/apps" />;

	return <Redirect to={`/instances/${instance.version}`} />;
};

export default AppInfo;
