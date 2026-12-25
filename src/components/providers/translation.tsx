import { locale } from "@tauri-apps/plugin-os";
import {
	type ReactNode,
	useEffect,
	useState,
	useSyncExternalStore,
} from "react";
import { IntlProvider } from "use-intl";
import {
	changeLanguage,
	DEFAULT_LANGUAGE,
	getTranslations,
	isLanguage,
	subscribeTranslations,
} from "#lib/core/i18n.js";
import { getLanguage } from "#lib/settings/preferences.js";

// The language part of a locale tag ("pl" for "pl-PL"); undefined for a tag
// that is not one
const languageOf = (tag: string) => {
	try {
		return new Intl.Locale(tag).language;
	} catch {
		return undefined;
	}
};

/**
 * The language to display for a stored preference. A supported language is
 * used as is; "sys", nothing or anything unknown follows the operating system,
 * falling back to the default when the system language is not available.
 */
const resolveLanguage = async (preference?: string | null) => {
	if (preference && isLanguage(preference)) return preference;
	const systemLocale = await locale().catch(() => null);
	const language = systemLocale ? languageOf(systemLocale) : undefined;
	return language && isLanguage(language) ? language : DEFAULT_LANGUAGE;
};

/** Switches the display language to match a stored preference. */
const applyLanguage = async (preference?: string | null) => {
	await changeLanguage(await resolveLanguage(preference));
};

const TranslationProvider = ({ children }: { children: ReactNode }) => {
	const { language, messages } = useSyncExternalStore(
		subscribeTranslations,
		getTranslations,
	);
	// Holds the app back until the saved language is applied, so nothing is
	// shown (or asked, like the update prompt) in the wrong language first.
	const [resolved, setResolved] = useState(false);

	// Screen readers pick their voice by it, and the browser its hyphenation
	useEffect(() => {
		document.documentElement.lang = language;
	}, [language]);

	useEffect(() => {
		getLanguage()
			.then(applyLanguage)
			.catch(() => {})
			.finally(() => setResolved(true));
	}, []);

	return (
		<IntlProvider locale={language} messages={messages}>
			{resolved ? children : null}
		</IntlProvider>
	);
};

export default TranslationProvider;
export { applyLanguage };
