import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

// These renderer modules use Vite aliases; reuse the project's test loader to resolve them under node:test.
register("../../../../scripts/dj-sim/loader.mjs", import.meta.url);

const [{ useNav }, viewState, { openSettingsUpdates }] = await Promise.all([
  import("../state/nav.ts"),
  import("../state/viewState.ts"),
  import("./settingsNavigation.ts"),
]);

const settingsRoute = JSON.stringify({ name: "settings" });
const settingsScroll = viewState.scrollKey(settingsRoute);

test("the update banner opens Settings on its app tab and clears a stale scroll position", () => {
  const previous = useNav.getState();
  useNav.setState({
    ...previous,
    route: { name: "home" },
    section: "home",
    stack: [],
    ahead: [],
    last: { settings: { name: "settings" } },
  });
  viewState.setViewValue(settingsRoute, "settings:tab", "look");
  viewState.setViewValue(settingsRoute, "settings:focus", null);
  viewState.setScroll(settingsScroll, 720);

  try {
    openSettingsUpdates();

    assert.deepEqual(useNav.getState().route, { name: "settings" });
    assert.equal(useNav.getState().section, "settings");
    assert.equal(viewState.getViewValue(settingsRoute, "settings:tab"), "app");
    assert.equal(viewState.getViewValue(settingsRoute, "settings:focus"), "updates");
    assert.equal(viewState.getScroll(settingsScroll), 0);
  } finally {
    useNav.setState(previous, true);
  }
});

test("clicking the update banner while already in Settings still requests the update section", () => {
  const previous = useNav.getState();
  useNav.setState({
    ...previous,
    route: { name: "settings" },
    section: "settings",
    stack: [],
    ahead: [],
    last: { settings: { name: "settings" } },
  });
  viewState.setViewValue(settingsRoute, "settings:tab", "playback");
  viewState.setViewValue(settingsRoute, "settings:focus", null);
  viewState.setScroll(settingsScroll, 460);

  try {
    openSettingsUpdates();

    assert.deepEqual(useNav.getState().route, { name: "settings" });
    assert.equal(useNav.getState().stack.length, 0, "opening the current route should not add duplicate history");
    assert.equal(viewState.getViewValue(settingsRoute, "settings:tab"), "app");
    assert.equal(viewState.getViewValue(settingsRoute, "settings:focus"), "updates");
    assert.equal(viewState.getScroll(settingsScroll), 0);
  } finally {
    useNav.setState(previous, true);
  }
});
