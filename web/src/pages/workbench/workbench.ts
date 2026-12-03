import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./workbench.page.css";

import { mountSettingsSheet } from "../../app/settingssheet";
import { bootPage } from "../../ui/boot";
import { mountWorkbench } from "./page";

/**
 * The workbench: one forecast read in depth along a line or at a point, the
 * section, the profile and the hours ahead side by side on one axis of
 * pressure. `pages/workbench/page.ts` puts it together.
 */

// The page's dictionary before its first render (`i18n.ts`).
await bootPage({ path: "/workbench" });
mountWorkbench(document.getElementById("workbench") as HTMLElement);
mountSettingsSheet(
  document.getElementById("settings-toggle")!,
  document.getElementById("settings-sheet")!,
  document.getElementById("settings-body")!,
  document.getElementById("settings-languages")!,
  { zone: true },
);
