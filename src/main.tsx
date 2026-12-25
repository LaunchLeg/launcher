import * as Sentry from "@sentry/react";
import React from "react";
import ReactDOM from "react-dom/client";
import { defaultOptions } from "tauri-plugin-sentry-api";
import BRAND from "#lib/core/brand.js";
import { loadInterfaceSize } from "#lib/settings/interfaceSize.js";
import { loadTheme } from "#lib/settings/theme.js";
import App from "./app.js";

// Events go to the Rust side over IPC (defaultOptions), which cleans them and
// sends them on while the user's setting allows it (src-tauri/src/system/reports)
if (BRAND.errorReports) Sentry.init(defaultOptions);

// Before anything shows: the user's own theme (without it the build's stays)
// and the size they picked
await Promise.all([
	loadTheme().catch((err) =>
		console.warn("Loading the custom theme failed:", err),
	),
	loadInterfaceSize().catch((err) =>
		console.warn("Setting the interface size failed:", err),
	),
]);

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
