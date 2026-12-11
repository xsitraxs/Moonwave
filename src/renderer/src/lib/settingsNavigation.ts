import { useNav } from "../state/nav";
import { scrollKey, setScroll, setViewValue } from "../state/viewState";

const SETTINGS_ROUTE = { name: "settings" } as const;
const SETTINGS_ROUTE_KEY = JSON.stringify(SETTINGS_ROUTE);

/** Open the update controls, even when Settings remembers a different tab or scroll position. */
export function openSettingsUpdates() {
  setViewValue(SETTINGS_ROUTE_KEY, "settings:tab", "app");
  setViewValue(SETTINGS_ROUTE_KEY, "settings:focus", "updates");
  setScroll(scrollKey(SETTINGS_ROUTE_KEY), 0);
  useNav.getState().open("settings", SETTINGS_ROUTE);
}
