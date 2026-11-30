import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "../../style.css";
import "./workbench.css";

import { mountSettingsSheet } from "../../app/settingssheet";
import { applyPageMeta } from "../../site/pagemeta";
import { applyStaticMessages, localeReady } from "../../ui/i18n/i18n";
import { applyTheme } from "../../ui/theme";
import { mountWorkbench } from "./page";

/**
 * The workbench: one forecast read in depth along a line or at a point, the
 * section, the profile and the hours ahead side by side on one axis of
 * pressure. `pages/workbench/page.ts` puts it together.
 */

// The page's dictionary before its first render (`i18n.ts`).
await localeReady;
applyStaticMessages();
applyTheme();
applyPageMeta({ path: "/workbench" });
mountWorkbench(document.getElementById("workbench") as HTMLElement);
mountSettingsSheet(
  document.getElementById("settings-toggle")!,
  document.getElementById("settings-sheet")!,
  document.getElementById("settings-body")!,
  document.getElementById("settings-languages")!,
  { zone: true },
);
