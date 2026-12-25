/**
 * Authenticode signing of Windows builds, from the environment `yarn tauri
 * build` runs in. Optional: without these, the build isn't signed. See
 * docs/development/releasing.md, "Signing for Windows".
 *
 *   WINDOWS_SIGN_COMMAND            a command that signs one file, %1
 *   WINDOWS_CERTIFICATE_THUMBPRINT  or a certificate in the user's store,
 *   WINDOWS_TIMESTAMP_URL           and the server that dates its signatures
 */
class SigningError extends Error {}

const TIMESTAMP_URL = "http://timestamp.digicert.com";

/**
 * What to merge into Tauri's bundle.windows, or nothing when not set up.
 * @param {Record<string, string | undefined>} env
 */
const windowsSigning = (env) => {
	const command = env.WINDOWS_SIGN_COMMAND?.trim();
	// As certificate dialogs show it, with spaces
	const thumbprint = env.WINDOWS_CERTIFICATE_THUMBPRINT?.replace(/\s/g, "");
	if (command && thumbprint)
		throw new SigningError(
			"set WINDOWS_SIGN_COMMAND or WINDOWS_CERTIFICATE_THUMBPRINT, not both",
		);
	if (command) {
		if (!command.includes("%1"))
			throw new SigningError(
				"WINDOWS_SIGN_COMMAND: needs %1, where the file to sign goes",
			);
		return { signCommand: command };
	}
	if (!thumbprint) return undefined;
	if (!/^[0-9a-f]{40}$/i.test(thumbprint))
		throw new SigningError(
			"WINDOWS_CERTIFICATE_THUMBPRINT: use the certificate's SHA-1 thumbprint, 40 hex digits",
		);
	return {
		certificateThumbprint: thumbprint,
		digestAlgorithm: "sha256",
		timestampUrl: env.WINDOWS_TIMESTAMP_URL?.trim() || TIMESTAMP_URL,
	};
};

export { SigningError, windowsSigning };
