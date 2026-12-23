import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/loadModule.ts";

const portal = { appid: "620", name: "Portal 2", nonSteam: false };
const other = { appid: "400", name: "Portal", nonSteam: false };

function setup() {
  const selected: string[] = [];
  const tabs: string[] = [];
  const api = loadModule("lib/gameSettingsShortcut.tsx", {
    "@decky/ui": {
      Navigation: { OpenQuickAccessMenu: (tab: string) => tabs.push(tab) },
      QuickAccessTab: { Decky: "Decky" },
    },
    "./steamCompat": { isManagedType: (type: number) => type === 1, STEAM_SHORTCUT_APP_TYPE: 1073741824 },
    "../i18n": { t: (key: string) => key },
  }, {
    window: { DeckyPluginLoader: { deckyState: { setActivePlugin: (plugin: string) => selected.push(plugin) } } },
  });
  return { api, selected, tabs };
}

test("opening a library game selects Freedom Control and delivers that game to a mounted panel", () => {
  const { api, selected, tabs } = setup();
  const seen: string[] = [];
  const off = api.onGameSettingsRequest((game: typeof portal) => seen.push(game.appid));
  api.openGameSettings(portal);
  assert.deepEqual(seen, ["620"]);
  assert.deepEqual(selected, ["Freedom Control"]);
  assert.deepEqual(tabs, ["Decky"]);
  off();
});

test("a request made before the panel mounts is delivered once, including after reopening", () => {
  const { api } = setup();
  const seen: string[] = [];
  const handler = (game: typeof portal) => seen.push(game.appid);
  api.openGameSettings(portal);
  const off = api.onGameSettingsRequest(handler);
  assert.deepEqual(seen, ["620"]);
  off();
  api.openGameSettings(other);
  const offAgain = api.onGameSettingsRequest(handler);
  assert.deepEqual(seen, ["620", "400"]);
  offAgain();
  api.onGameSettingsRequest(handler);
  assert.deepEqual(seen, ["620", "400"]);
});

for (const decky of [3, 4]) test(`Decky ${decky} Manage submenu opens the selected overview and unpatches`, () => {
  const seen: string[] = [];
  let after: ((this: any, args: unknown[], result: any) => any) | undefined;
  let unpatched = false;
  class LibraryMenu { BuildManageSubmenu() { return []; } }
  const wrapper = Object.assign(() => {}, { toString: () => "navigator:" });
  const module = { context: { toString: () => "().LibraryContextMenu" }, wrapper };
  const { onGameSettingsRequest, registerGameSettingsShortcut } = loadModule("lib/gameSettingsShortcut.tsx", {
    "@decky/ui": {
      MenuItem: "MenuItem",
      Navigation: { OpenQuickAccessMenu: () => {} },
      QuickAccessTab: { Decky: "Decky" },
      findModuleChild: (select: (candidate: unknown) => any) => decky === 3 ? select(module) : null,
      fakeRenderComponent: () => ({ type: LibraryMenu }),
      afterPatch: (prototype: unknown, name: string, handler: typeof after) => {
        assert.equal(prototype, LibraryMenu.prototype);
        assert.equal(name, "BuildManageSubmenu");
        after = handler;
        return { unpatch: () => { unpatched = true; } };
      },
    },
    "./steamCompat": { isManagedType: (type: number) => type === 1, STEAM_SHORTCUT_APP_TYPE: 1073741824 },
    "../i18n": { t: (key: string) => key },
  }, { window: {
    Router: { MainRunningApp: { appid: 400 } },
    DeckyPluginLoader: { deckyState: { setActivePlugin: () => {} } },
    ...(decky === 4 && { DFL: { findVar: (predicate: (value: any) => boolean) => [{}, () => {}, LibraryMenu].find(predicate) } }),
  } });
  onGameSettingsRequest((game: typeof portal) => seen.push(game.appid));
  const cleanup = registerGameSettingsShortcut();
  assert.ok(after);
  const owner = { props: { overview: { appid: 620, display_name: "Portal 2", app_type: 1 } } };
  const original = { key: "original", props: {} };
  const menu = after.call(owner, [], [original]);
  assert.ok(menu.includes(original));
  assert.equal(menu.length, 2);
  menu.find((entry: any) => entry !== original).props.onSelected();
  assert.deepEqual(seen, ["620"]);
  assert.equal(after.call(owner, [], menu).length, 2);
  const tool = { props: { overview: { appid: 7, app_type: 4 } } };
  assert.deepEqual(after.call(tool, [], [original]), [original]);
  const shortcut = { props: { overview: { appid: -365966572, app_type: 1073741824 } } };
  after.call(shortcut, [], [original])[0].props.onSelected();
  assert.deepEqual(seen, ["620", "3929000724"]);
  cleanup();
  assert.equal(unpatched, true);
});
