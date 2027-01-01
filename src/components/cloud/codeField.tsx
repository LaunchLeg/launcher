import { useId, useState } from "react";
import { useTranslations } from "use-intl";
import { useCloud } from "#components/providers/cloud.js";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import { SettingField } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";

/**
 * Shown while the browser is open to connect the cloud: takes the code from
 * its page, for when it can't bring the player back by itself.
 */
const CloudCodeField = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { connecting, finish } = useCloud();
	const id = useId();
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);

	if (!connecting) return null;
	return (
		<SettingField
			label={t("cloud.code.label")}
			hint={t("cloud.code.hint")}
			htmlFor={id}
		>
			<form
				className="flex flex-row gap-1.5"
				onSubmit={async (event) => {
					event.preventDefault();
					setBusy(true);
					try {
						await finish(code);
						setCode("");
					} catch (err) {
						await showError(err);
					} finally {
						setBusy(false);
					}
				}}
			>
				<TextInput
					id={id}
					mono
					autoComplete="off"
					spellCheck={false}
					value={code}
					onChange={(event) => setCode(event.target.value)}
				/>
				<Button type="submit" disabled={busy || !code.trim()}>
					{t("cloud.code.finish")}
				</Button>
			</form>
		</SettingField>
	);
};

export default CloudCodeField;
