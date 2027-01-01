import { useEffect } from "react";
import { Redirect, Route, Router, Switch } from "wouter";

import "./app.css";
// The build's theme (VITE_THEME), resolved in vite.config.ts
import "#theme";
import { GameCollectionsDialog } from "#components/dialogs/collections.js";
import { LogDialog } from "#components/dialogs/gameLog.js";
import GameLookDialog from "#components/dialogs/gameLook.js";
import LeaveSettingsDialog from "#components/dialogs/leaveSettings.js";
import MoveGamesDialog from "#components/dialogs/moveGames.js";
import OwnGameDialog from "#components/dialogs/ownGame.js";
import ShareGameDialog from "#components/dialogs/shareGame.js";
import { StartFailedDialog } from "#components/dialogs/startFailed.js";
import UninstallGameDialog from "#components/dialogs/uninstallGame.js";
import WelcomeDialog from "#components/dialogs/welcome.js";
import { WhatsNewDialog } from "#components/dialogs/whatsNew.js";
import Unattended from "#components/download/unattended.js";
import { AuthProvider } from "#components/providers/auth.js";
import { AuthorMode } from "#components/providers/author.js";
import { CloudProvider } from "#components/providers/cloud.js";
import { DownloadProvider } from "#components/providers/download.js";
import { GuideProvider } from "#components/providers/guide.js";
import { LibraryProvider, useLibrary } from "#components/providers/library.js";
import { LibraryGamesProvider } from "#components/providers/libraryGames.js";
import { DeepLinkProvider } from "#components/providers/links.js";
import {
	RegistryProvider,
	useRegistry,
} from "#components/providers/registry.js";
import { RunningProvider } from "#components/providers/running.js";
import { SessionBackups } from "#components/providers/saves.js";
import { ScriptProvider } from "#components/providers/script.js";
import TranslationProvider from "#components/providers/translation.js";
import { UpdatesProvider } from "#components/providers/updates.js";
import {
	SettingsDraftProvider,
	useLeaveSettings,
} from "#components/settings/draft.js";
import Accessibility from "#components/shell/accessibility.js";
import ErrorBoundary from "#components/shell/errorScreen.js";
import FileDrop from "#components/shell/fileDrop.js";
import FreshGames from "#components/shell/fresh.js";
import { FullscreenWindow } from "#components/shell/fullscreen.js";
import Palette from "#components/shell/palette.js";
import { Taskbar, TrayMenu } from "#components/shell/tray.js";
import { RememberGames } from "#components/shell/unlisted.js";
import { ContextMenuProvider } from "#components/ui/contextMenu.js";
import { useErrors } from "#lib/core/hooks.js";
import { syncTransferSettings } from "#lib/download/transfer.js";
import { hideSplash } from "#lib/system/splash.js";
import updater, { CHECK_EVERY } from "#lib/system/updater.js";
import BackgroundLaunches from "#pages/apps/[appId]/instances/[instanceId]/components/backgroundLaunch.js";
import Instance from "#pages/apps/[appId]/instances/[instanceId]/page.js";
import InstanceSettings from "#pages/apps/[appId]/instances/[instanceId]/settings/page.js";
import AppInfo from "#pages/apps/[appId]/page.js";
import Apps from "#pages/apps/page.js";
import Browse from "#pages/browse/page.js";
import Developer from "#pages/developer/page.js";
import Fullscreen from "#pages/fullscreen/page.js";
import Library from "#pages/library/page.js";
import LauncherSettings from "#pages/settings/page.js";
import Tools from "#pages/tools/page.js";

// Sits below the translation provider, so it only runs once the display
// language is known and the update prompts come up translated.
const UpdateCheck = () => {
	const { showError } = useErrors();
	// biome-ignore lint/correctness/useExhaustiveDependencies: set up once, at startup
	useEffect(() => {
		updater().catch((err) => showError(err));
		const timer = window.setInterval(() => updater(false), CHECK_EVERY);
		return () => window.clearInterval(timer);
	}, []);

	return null;
};

// Below the translation provider too: by then the pages can show, with the
// registries and the library they need
const SplashEnd = () => {
	const { loading } = useRegistry();
	const { loading: libraryLoading } = useLibrary();
	const ready = !loading && !libraryLoading;
	useEffect(() => {
		if (ready) hideSplash();
	}, [ready]);
	return null;
};

function Launcher() {
	const { aroundNav } = useLeaveSettings();
	// The backend starts downloads with the saved settings (see lib/download/transfer)
	useEffect(() => {
		syncTransferSettings().catch((err) =>
			console.warn("Handing over the download settings failed:", err),
		);
	}, []);
	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (import.meta.env.DEV) return;
			if (
				event.key === "F5" ||
				(event.ctrlKey && event.key === "r") ||
				(event.metaKey && event.key === "r")
			) {
				event.preventDefault();
				sessionStorage.clear();
			}
		};
		const handleContextMenu = (event: MouseEvent) => {
			if (import.meta.env.DEV) return;
			// Text fields keep theirs, to paste with
			if (
				event.target instanceof Element &&
				event.target.closest("input, textarea")
			)
				return;
			event.preventDefault();
		};

		document.addEventListener("keydown", handleKeyDown);
		document.addEventListener("contextmenu", handleContextMenu);
		return () => {
			document.removeEventListener("keydown", handleKeyDown);
			document.removeEventListener("contextmenu", handleContextMenu);
		};
	}, []);

	return (
		<Router aroundNav={aroundNav}>
			{/* The registries keep the installed games' images: they read the library */}
			<LibraryProvider>
				<RegistryProvider>
					<RunningProvider>
						<TranslationProvider>
							{/* Another computer's saves and data, where one is connected */}
							<CloudProvider>
								<SplashEnd />
								<UpdateCheck />
								<LeaveSettingsDialog />
								<GameCollectionsDialog />
								<OwnGameDialog />
								<GameLookDialog />
								<ShareGameDialog />
								<FreshGames />
								<SessionBackups />
								<RememberGames />
								<AuthorMode />
								{/* Explains torrents and the like before the first one */}
								<GuideProvider>
									{/* Steam sign-in, only when a download needs it */}
									<AuthProvider>
										{/* Asks before a download runs a script, and shows it running */}
										<ScriptProvider>
											<DownloadProvider>
												<Unattended />
												<Taskbar />
												<UpdatesProvider>
													<DeepLinkProvider>
														<LibraryGamesProvider>
															<Accessibility />
															<TrayMenu />
															<StartFailedDialog />
															<MoveGamesDialog />
															<UninstallGameDialog />
															{/* After the one it is opened from */}
															<LogDialog />
															<WhatsNewDialog />
															<FileDrop />
															<FullscreenWindow />
															<WelcomeDialog />
															<Palette />
															{/* The right-click menu of games and tools */}
															<ContextMenuProvider>
																<BackgroundLaunches />
																<Switch>
																	<Route path="/">
																		<Redirect to="/apps" />
																	</Route>
																	<Route path="/apps" nest>
																		<Route path="/" component={Apps} />
																		<Route path="/:appId" nest>
																			<Route path="/" component={AppInfo} />
																			<Route path="/instances" nest>
																				<Route path="/:instanceId" nest>
																					<Route path="/">
																						<Instance />
																					</Route>
																					<Route
																						path="/settings/:section?"
																						component={InstanceSettings}
																					/>
																				</Route>
																			</Route>
																		</Route>
																	</Route>
																	<Route path="/library" component={Library} />
																	<Route
																		path="/fullscreen"
																		component={Fullscreen}
																	/>
																	<Route path="/fullscreen/:appId/:instanceId">
																		<Instance fullscreen />
																	</Route>
																	<Route path="/tools" component={Tools} />
																	<Route
																		path="/browse/:registryId?"
																		component={Browse}
																	/>
																	{/* Downloads and Launcher without an instance */}
																	<Route
																		path="/settings/:section?"
																		component={LauncherSettings}
																	/>
																	<Route
																		path="/developer"
																		component={Developer}
																	/>
																	<Route>
																		<Redirect to="/apps" />
																	</Route>
																</Switch>
															</ContextMenuProvider>
														</LibraryGamesProvider>
													</DeepLinkProvider>
												</UpdatesProvider>
											</DownloadProvider>
										</ScriptProvider>
									</AuthProvider>
								</GuideProvider>
							</CloudProvider>
						</TranslationProvider>
					</RunningProvider>
				</RegistryProvider>
			</LibraryProvider>
		</Router>
	);
}

// The unapplied settings are kept outside the router, which asks about them
const App = () => (
	<ErrorBoundary>
		<SettingsDraftProvider>
			<Launcher />
		</SettingsDraftProvider>
	</ErrorBoundary>
);

export default App;
