/** Every dictionary at once, registered with `i18n.ts` as this module
 * evaluates, for the build tooling, which writes each language's copy of a
 * page synchronously (`web/tooling/sitepages.ts`, `stormpages.ts`). A page
 * never imports it: that would put all thirteen back in its first load,
 * where `loadLocale` fetches the one it reads. */

import { registerMessages, type Locale, type MessageKey } from "./i18n";
import { ar } from "./locales/ar";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { ja } from "./locales/ja";
import { ko } from "./locales/ko";
import { ne } from "./locales/ne";
import { pt } from "./locales/pt";
import { ru } from "./locales/ru";
import { tr } from "./locales/tr";
import { zh } from "./locales/zh";
import { zhHant } from "./locales/zh-hant";

export const ALL_MESSAGES: Record<Locale, Record<MessageKey, string>> = {
  zh,
  "zh-Hant": zhHant,
  en,
  ja,
  ko,
  de,
  fr,
  es,
  pt,
  tr,
  ru,
  ne,
  ar,
};

for (const [code, messages] of Object.entries(ALL_MESSAGES) as [Locale, Record<MessageKey, string>][]) {
  registerMessages(code, messages);
}
