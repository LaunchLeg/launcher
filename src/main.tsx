import * as Sentry from "@sentry/react";
import React from "react";
import ReactDOM from "react-dom/client";
import { defaultOptions } from "tauri-plugin-sentry-api";
import { FULLSCREEN, hasFullscreen } from "#components/shell/fullscreen.js";
import BRAND from "#lib/core/brand.js";
import {
	currentFullscreenSettings,
	loadFullscreenSettings,
} from "#lib/settings/fullscreen.js";
import { loadInterfaceSize } from "#lib/settings/interfaceSize.js";
import { loadTheme } from "#lib/settings/theme.js";
import App from "./app.js";

// Events go to the Rust side over IPC (defaultOptions), which cleans them and
// sends them on while the user's setting allows it (src-tauri/src/system/reports)
if (BRAND.errorReports) Sentry.init(defaultOptions);

// Before anything shows: the user's own theme (without it the build's stays),
// the size they picked and the full screen view's settings
await Promise.all([
	loadTheme().catch((err) =>
		console.warn("Loading the custom theme failed:", err),
	),
	loadInterfaceSize().catch((err) =>
		console.warn("Setting the interface size failed:", err),
	),
	loadFullscreenSettings().catch((err) =>
		console.warn("Reading the full screen settings failed:", err),
	),
]);
if (
	hasFullscreen &&
	currentFullscreenSettings().start &&
	window.location.pathname === "/"
)
	window.history.replaceState(null, "", FULLSCREEN);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement, {
	// What the error screen caught, and what nothing did; React logs them
	// without it
	...(BRAND.errorReports && {
		onCaughtError: Sentry.reactErrorHandler(),
		onUncaughtError: Sentry.reactErrorHandler(),
	}),
}).render(
	<React.StrictMode>
		<App />
	</React.StrictMode>,
);
