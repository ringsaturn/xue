import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./workbench.page.css";

import { mountSettingsSheet } from "../../app/settingssheet";
import { bootPage } from "../../ui/boot";
import { required } from "../../ui/dom";
import { mountWorkbench } from "./page";

/**
 * The workbench: one forecast read in depth along a line or at a point, the
 * section, the profile and the hours ahead side by side on one axis of
 * pressure. `pages/workbench/page.ts` puts it together.
 */

// The page's dictionary before its first render (`i18n.ts`).
await bootPage({ path: "/workbench" });
mountWorkbench(required<HTMLElement>("workbench"));
mountSettingsSheet(
  required("settings-toggle"),
  required("settings-sheet"),
  required("settings-body"),
  required("settings-languages"),
  { zone: true },
);
