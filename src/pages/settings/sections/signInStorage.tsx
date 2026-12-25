import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { SettingRow } from "#components/ui/settings.js";
import { getSessionPlace, type SessionPlace } from "#lib/download/auth.js";
import { hostOs } from "#lib/instance/variants.js";

/** Says where the signed-in Steam account's sign-in is kept on this computer. */
const SignInStorageRow = ({ account }: { account: string }) => {
	const t = useTranslations();
	const [place, setPlace] = useState<SessionPlace | null>(null);

	useEffect(() => {
		let current = true;
		getSessionPlace(account)
			.catch(() => null)
			.then((found) => {
				if (current) setPlace(found);
			});
		return () => {
			current = false;
		};
	}, [account]);

	if (!place) return null;
	return (
		<SettingRow
			label={t("settings.launcher.sign_in_storage.label")}
			hint={
				place.place === "file"
					? t("settings.launcher.sign_in_storage.file", { path: place.path })
					: hostOs() === "windows"
						? t("settings.launcher.sign_in_storage.credential_manager")
						: t("settings.launcher.sign_in_storage.keyring")
			}
		/>
	);
};

export default SignInStorageRow;
