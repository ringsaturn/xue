import { applyPageMeta } from "../site/pagemeta";
import { applyStaticMessages, localeReady, onLocaleChange } from "./i18n/i18n";
import { mountLanguagePicker } from "./sheet";
import { applyTheme, printOnPaper, toggleTheme } from "./theme";

export interface BootOptions {
  /** The page's path for its canonical and hreflang links. Left out by a
   * page that writes its head itself once it knows what it shows. */
  path?: string;
  /** Keep the theme on paper while printing: the scrolling pages only, since
   * the map pages would rebuild their basemap. */
  print?: boolean;
  /** False on a page that stays in English (the API console): no dictionary
   * to wait for and no static copy to rewrite. */
  localized?: boolean;
}

/**
 * What every page entry does before its own code: rewrite the static shell
 * into the visitor's locale once its dictionary is in (`i18n.ts`), apply the
 * appearance, and write the page's head. Then the header's theme toggle and
 * language picker, on the pages whose markup carries them; the map pages put
 * both in the settings sheet, which each mounts itself (`app/settingssheet.ts`
 * sits above `ui/`).
 */
export async function bootPage({ path, print = false, localized = true }: BootOptions = {}): Promise<void> {
  if (localized) {
    await localeReady;
    applyStaticMessages();
  }
  applyTheme();
  if (print) printOnPaper();
  if (path !== undefined) applyPageMeta({ path });

  document.getElementById("theme-toggle")?.addEventListener("click", () => toggleTheme());
  const langTrigger = document.getElementById("lang-toggle");
  const langSheet = document.getElementById("lang-sheet");
  const langList = document.getElementById("lang-list");
  if (langTrigger && langSheet && langList) {
    onLocaleChange(mountLanguagePicker(langTrigger, langSheet, langList));
  }
}
