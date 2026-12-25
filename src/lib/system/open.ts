import { invokeCommand } from "#lib/core/errors.js";

/**
 * Opens a folder in the system's file manager, or a file with its default
 * program. The backend refuses programs and scripts (system/open.rs).
 */
const openPath = (path: string) => invokeCommand<void>("open_path", { path });

export { openPath };
