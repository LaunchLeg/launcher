import type { ReactNode } from "react";
import { Redirect, useParams } from "wouter";
import { useApp, useMovedTo } from "#components/providers/instance.js";
import { useRegistry } from "#components/providers/registry.js";
import { useSeen } from "#components/shell/fresh.js";
import { useNoSidebar } from "#components/shell/games.js";
import Sidebar from "#components/shell/sidebar.js";

interface InstanceLayoutProps {
	children: ReactNode;
	// Replaces the sidebar, as the settings page does with its sections
	sidebar?: ReactNode;
}

/**
 * A game's pages, next to the launcher's sidebar, which marks the game and
 * the version that is open. A launcher with one game and one version has no
 * sidebar: the page fills the window.
 */
const InstanceLayout = ({ children, sidebar }: InstanceLayoutProps) => {
	const { loading } = useRegistry();
	const { appId, instanceId } = useParams();
	const appData = useApp(appId);
	const noSidebar = useNoSidebar(instanceId);
	const movedTo = useMovedTo();
	useSeen(appData?.id);
	if (!appId) return <Redirect to="~/apps" />;
	if (loading) return null;
	if (!appData) return <Redirect to={movedTo(appId, instanceId)} />;

	return (
		<div className="flex h-screen flex-row font-body">
			{sidebar ??
				(!noSidebar && (
					<Sidebar openAppId={appId} openInstanceId={instanceId} />
				))}
			{/* A container: the dock and settings size themselves from it */}
			<main className="@container relative flex h-full min-w-0 grow flex-col">
				{children}
			</main>
		</div>
	);
};

export default InstanceLayout;
