import "../../fonts/ibm-plex-mono/ibm-plex-mono.css";
import "./warming.page.css";

import { mountSettingsSheet } from "../../app/settingssheet";
import { bootPage } from "../../ui/boot";
import { required } from "../../ui/dom";
import { mountWarming } from "./page";

/**
 * The warming page: the ERA5 annual mean 2 m temperature anomaly of every
 * year since 1979 on a map, with the global mean, the latitude bands and
 * the trend beside it. `pages/warming/page.ts` puts it together.
 */

// The page's dictionary before its first render (`i18n.ts`).
await bootPage({ path: "/warming" });
mountWarming();
mountSettingsSheet(
  required("settings-toggle"),
  required("settings-sheet"),
  required("settings-body"),
  required("settings-languages"),
);
