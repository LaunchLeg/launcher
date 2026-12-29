# Translations

The launcher's texts are in `src/locales/`, one file per language: `en`, `it`, `pl`
and `ru`. English is the original. A translation is a normal commit; there's no
translation server.

## Translate without code

[Fink](https://fink.inlang.com) edits the files of a GitHub repository in the
browser. It shows all languages side by side and marks what is missing. Sign in
with GitHub; if you can't write to the repository, it works in your fork and you
open a pull request.

## Add a text

1. Add the key to `src/locales/en.json`, and to the other languages if you can
   translate it. Leave it out if you can't: the launcher shows the English text.
2. Use it: `t("settings.instance.verify")`, with `t` from `useTranslations()`.
   Outside React, use `translate` from `src/lib/core/i18n.ts`.
3. Run `yarn test`, which finds broken texts and keys English doesn't have.

**Texts that mention registries** also need a version under `own_registry`, with the
same key: brands with `BRAND_CUSTOM_REGISTRIES=false` show that one. In an error, write
`{authors}` for who to report it to.

Errors are keys too, under `errors.`

## Write texts

| You need | Write |
| --- | --- |
| A value | `Playing {name}` |
| A plural | `{count, plural, one {# game} other {# games}}` |
| A literal `{` | `'{` |

Use plain `'`, `-` and `...`, not the typographic ones.

**Keep the files' format:** nested, keys sorted, two spaces, LF, no newline at the
end. Don't run Biome or your editor's formatter on them.

## Add a language

1. Add its file to `src/locales/`.
2. Add it to `LOCALES` in `src/lib/core/i18n.ts`.
3. Add its name to `LANGUAGE_NAMES` in `src/pages/settings/sections/display.tsx`.
4. Add it to `locales` in `project.inlang/settings.json`.
