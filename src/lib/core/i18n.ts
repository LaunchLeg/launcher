import type {
	Messages as AppMessages,
	MessageKeys,
	NestedKeyOf,
	TranslationValues,
} from "use-intl";
import { createTranslator } from "use-intl/core";
import BRAND from "#lib/core/brand.js";
import en from "../../locales/en.json";

/*
 * The app's texts (src/locales) and the language they are shown in. Components
 * translate with use-intl's `useTranslations`; code outside React with
 * `translate`.
 *
 * A launcher that takes no other registries doesn't speak of them: the texts
 * under `own_registry` take the place of those with the same keys.
 */

type Messages = typeof en;

declare module "use-intl" {
	// Makes `t` accept only keys that en.json has
	interface AppConfig {
		Messages: Messages;
	}
}

type MessageKey = MessageKeys<AppMessages, NestedKeyOf<AppMessages>>;
/** What `useTranslations` gives, as far as code outside components needs it. */
type Translate = (key: MessageKey, values?: TranslationValues) => string;

const DEFAULT_LANGUAGE = "en";

// Each language's texts, loaded when it is picked. English is always there:
// other languages fall back to it
const LOCALES: Record<string, () => Promise<object>> = {
	en: async () => en,
	it: async () => (await import("../../locales/it.json")).default,
	pl: async () => (await import("../../locales/pl.json")).default,
	ru: async () => (await import("../../locales/ru.json")).default,
};
const AVAILABLE_LANGUAGES: readonly string[] = Object.keys(LOCALES);

// Languages are listed under their own name, so the right one can be found
// whatever language the launcher is currently showing
const LANGUAGE_NAMES: Record<string, string> = {
	en: "English",
	it: "Italiano",
	pl: "Polski",
	ru: "Русский",
};

/** A language's own texts, without the English ones it lacks. */
const loadTexts = (language: string) => LOCALES[language]();

const isLanguage = (code: string) => Object.hasOwn(LOCALES, code);

/**
 * `texts` with the English text wherever one is missing or empty. One that is
 * empty in English too is left out: `t` then shows its key.
 */
const withFallback = <T extends object>(texts: object, fallback: T): T =>
	Object.fromEntries(
		Object.entries(fallback).flatMap(([key, value]) => {
			const own = (texts as Record<string, unknown>)[key];
			const text =
				typeof value === "object"
					? withFallback(typeof own === "object" && own ? own : {}, value)
					: own || value;
			return text ? [[key, text]] : [];
		}),
	) as T;

interface Translations {
	language: string;
	messages: Messages;
	t: Translate;
}

const translationsOf = (language: string, texts: Messages): Translations => {
	const messages = BRAND.customRegistries
		? texts
		: withFallback(texts.own_registry, texts);
	return {
		language,
		messages,
		t: createTranslator({ locale: language, messages }),
	};
};

let current = translationsOf(DEFAULT_LANGUAGE, withFallback(en, en));
const listeners = new Set<() => void>();

/** The language in use and its texts, for the provider. */
const getTranslations = () => current;

const subscribeTranslations = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Switches the display language to one of AVAILABLE_LANGUAGES. */
const changeLanguage = async (language: string) => {
	if (language === current.language) return;
	current = translationsOf(
		language,
		withFallback(await loadTexts(language), en),
	);
	for (const listener of listeners) listener();
};

/** Translates into the language in use, outside React. */
const translate: Translate = (key, values) => current.t(key, values);

/** A number as the language in use writes it: "1.5", "1,5". */
const formatNumber = (
	value: number,
	options?: Intl.NumberFormatOptions,
): string => new Intl.NumberFormat(current.language, options).format(value);

// Translations only take text, numbers and dates as placeholder values
const toTranslationValues = (
	params: Record<string, unknown>,
): TranslationValues =>
	Object.fromEntries(
		Object.entries(params)
			.filter(([, value]) => value !== undefined && value !== null)
			.map(([name, value]) => [
				name,
				typeof value === "string" ||
				typeof value === "number" ||
				value instanceof Date
					? value
					: String(value),
			]),
	);

/**
 * The text of an error's key. The key may come from the backend, so nothing
 * checked that it has a text: without one, the key itself is shown, as for any
 * other text that is missing in English too. `{authors}` is who to report it to.
 */
const errorMessage = (
	t: Translate,
	key: string,
	params: Record<string, unknown> = {},
): string =>
	t(
		key as MessageKey,
		toTranslationValues({
			authors: t("errors.registry_authors", { brand: BRAND.name }),
			...params,
		}),
	);

export type { MessageKey, Translate };
export {
	AVAILABLE_LANGUAGES,
	changeLanguage,
	DEFAULT_LANGUAGE,
	errorMessage,
	formatNumber,
	getTranslations,
	isLanguage,
	LANGUAGE_NAMES,
	loadTexts,
	subscribeTranslations,
	translate,
	withFallback,
};
