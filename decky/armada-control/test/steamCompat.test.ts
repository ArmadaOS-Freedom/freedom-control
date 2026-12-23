import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as protonPolicy from "../src/lib/protonPolicy.ts";
import * as compatTools from "../src/lib/compatTools.ts";
import * as steamSettingWrites from "../src/lib/steamSettingWrites.ts";
import { loadModule } from "./helpers/loadModule.ts";

const experimental = "proton-experimental-arm64";
const stable = "proton_11-arm64";
const source = readFileSync(new URL("../src/lib/steamCompat.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function setup(tools = [experimental, stable]) {
  const details = new Map<number, any>();
  const overviews = new Map<number, any>();
  const globalWrites: string[] = [];
  let globalWriteAvailable = true;
  const launchOptions = new Map<number, string>();
  const appTools = new Map<number, string[]>();
  const loops = new Set<() => void>();
  const appStore = {
    m_bIsInitialized: true,
    get allApps() { return [...overviews.values()]; },
    GetAppOverviewByAppID: (id: number) => overviews.get(id),
  };
  const window = {
    setTimeout, clearTimeout,
    setInterval: (callback: () => void, ms: number) => {
      if (ms !== 2000) return setInterval(callback, ms);
      loops.add(callback);
      return callback;
    },
    clearInterval: (timer: any) => { if (!loops.delete(timer)) clearInterval(timer); },
    appStore,
  };
  const library = loadModule("lib/steamLibrary.ts", {}, { window });
  const pluginWrappers = loadModule("lib/pluginLaunchWrappers.ts", {});
  const listeners = new Map<number, Set<(value: any) => void>>();
  const writes: Array<[number, string]> = [];
  let lagWrites = false;
  const launchWrites: number[] = [];
  const exports: any = {};
  runInNewContext(compiled, {
    exports,
    require: (id: string) => {
      if (id === "./protonPolicy") return protonPolicy;
      if (id === "./compatTools") return compatTools;
      if (id === "./steamLibrary") return library;
      if (id === "./steamSettingWrites") return steamSettingWrites;
      if (id === "./pluginLaunchWrappers") return pluginWrappers;
      if (id === "./compatManager") return {
        getCompatManagerTools: async () => { throw new Error("Discovery unavailable"); },
      };
      throw new Error(`Unexpected import: ${id}`);
    },
    window: {
      ...window,
      appDetailsStore: { GetAppDetails: (id: number) => details.get(id) },
      SteamClient: {
        Settings: {
          GetGlobalCompatTools: async () => tools.map((name) => ({ name })),
          SpecifyGlobalCompatTool: async (name: string) => {
            if (!globalWriteAvailable) throw new Error("Global mapping not ready");
            globalWrites.push(name);
          },
        },
        Apps: {
          GetAvailableCompatTools: async (appid: number) => (appTools.get(appid) || []).map(name => ({ name })),
          RegisterForAppDetails: (appid: number, callback: (value: any) => void) => {
            const callbacks = listeners.get(appid) || new Set();
            listeners.set(appid, callbacks);
            callbacks.add(callback);
            callback(details.get(appid));
            return { unregister: () => callbacks.delete(callback) };
          },
          SpecifyCompatTool: async (appid: number, name: string) => {
            writes.push([appid, name]);
            if (lagWrites) return;
            const current = details.get(appid);
            current.strCompatToolName = name || stable;
            current.nCompatToolPriority = name ? 250 : 0;
            for (const callback of listeners.get(appid) || []) callback(current);
          },
          SetAppLaunchOptions: async (appid: number, options: string) => {
            launchWrites.push(appid);
            launchOptions.set(appid, options);
            details.get(appid).strLaunchOptions = options;
          },
        },
      },
    },
  });
  function game(appid: number, tool = stable, priority = 0, type = 1) {
    const local = { installed: true };
    overviews.set(appid, { appid, app_type: type, GetPerClientData: (client: string) => client === "local" ? local : undefined });
    details.set(appid, { strCompatToolName: tool, nCompatToolPriority: priority, strLaunchOptions: "" });
    return { appid: String(appid >>> 0), local };
  }
  const idle = () => new Promise(resolve => setImmediate(resolve));
  const tick = async () => { loops.forEach(callback => callback()); await idle(); };
  const update = (id: number) => { for (const cb of listeners.get(id) || []) cb(details.get(id)); };
  return { api: exports as typeof import("../src/lib/steamCompat.ts"), game, writes, launchWrites, launchOptions, globalWrites, appTools, library, pluginWrappers,
    appStore, overviews, details, listeners, loops, idle, tick, update,
    lagWrites: () => { lagWrites = true; },
    setGlobalWriteAvailable: (available: boolean) => { globalWriteAvailable = available; } };
}

test("consecutive Proton writes mask old snapshots but accept an external pin", async () => {
  const { api, game, details, lagWrites } = setup();
  game(1, stable, 250);
  lagWrites();
  const first = api.specifyCompatTool("1", experimental);
  const second = api.specifyCompatTool("1", api.FOLLOW_STEAM_COMPAT);
  await Promise.all([first, second]);
  const selection = async () => api.compatSelection(await api.resolveCompatState("1"));
  assert.equal(await selection(), api.FOLLOW_STEAM_COMPAT);
  details.get(1).strCompatToolName = experimental;
  assert.equal(await selection(), api.FOLLOW_STEAM_COMPAT);
  details.get(1).strCompatToolName = "external-proton";
  assert.equal(await selection(), "external-proton");
  details.get(1).strCompatToolName = experimental;
  assert.equal(await selection(), experimental);
});

test("global Follow Steam leaves new games and existing overrides alone, while adding the launch wrapper", async () => {
  const { api, game, writes, launchWrites } = setup();
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, true, [], [experimental]);
  await api.sweepInstalledGames([game(1), game(2, experimental, 250), game(3, "steamlinuxruntime")]);
  assert.deepEqual(writes, []);
  assert.deepEqual(launchWrites.sort(), [1, 2, 3]);
  assert.deepEqual(Array.from(api.handledGameAppids()), ["1", "2", "3"]);
  assert.equal(protonPolicy.factoryDefaultTransition(api.FOLLOW_STEAM_COMPAT, true, stable, [experimental], [{ id: experimental, label: experimental }]), null);
});

test("changing a named default to Follow Steam clears only matching game pins", async () => {
  const { api, game, writes } = setup();
  game(1, experimental, 250);
  game(2, stable, 250);
  game(3, experimental, 0);
  game(4, experimental, 250, 4);
  api.configureCompatPolicy(experimental, true, [], [experimental]);
  await api.migrateWindowsCompatTool(["1", "2", "3", "4"], experimental, api.FOLLOW_STEAM_COMPAT);
  assert.deepEqual(writes, [[1, ""]]);
});

test("Follow Steam can clear known pins to a missing default without tool discovery", async () => {
  const { api, game, writes } = setup([]);
  game(1, "", 0);
  game(2, stable, 250);
  game(3, "", 0);
  await api.migrateWindowsCompatTool(["1", "2", "3"], "removed-proton", api.FOLLOW_STEAM_COMPAT, ["1", "2"]);
  assert.deepEqual(writes, [[1, ""]]);
});

test("Use Default clears the mapping when the global choice is Follow Steam", async () => {
  const { api, game, writes } = setup();
  game(1, experimental, 250);
  await api.specifyCompatTool("1", api.FOLLOW_STEAM_COMPAT);
  assert.deepEqual(writes, [[1, ""]]);
  assert.equal(api.compatSelection({ tool: stable, priority: 0 }, api.FOLLOW_STEAM_COMPAT), api.FOLLOW_STEAM_COMPAT);
});

test("resetting a game under Follow Steam clears its pin without discovery or a known pin state", async () => {
  const { api, game, writes } = setup([]);
  game(1, experimental, 250);
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, true, [], [experimental]);
  assert.equal(await api.resetCompatToolToDefault("1", null), "");
  assert.deepEqual(writes, [[1, ""]]);
});

test("reset all under Follow Steam clears game pins and preserves tool apps", async () => {
  const { api, game, writes, launchWrites } = setup([]);
  game(1, experimental, 250);
  game(2, stable, 250);
  game(3, experimental, 250, 4);
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, true, [], [experimental]);
  await api.resetAllGamePolicies(["1", "2", "3"], null);
  assert.deepEqual(writes, [[1, ""], [2, ""]]);
  assert.deepEqual(launchWrites.sort(), [1, 2]);
});

test("switching away from Follow Steam migrates handled Windows games and preserves pins and Linux routes", async () => {
  const { api, game, writes } = setup();
  const games = [game(1), game(2, stable, 250), game(3, "steamlinuxruntime"), game(4, ""), game(5, stable, 0, 4)];
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, false, games.map(g => g.appid), [experimental]);
  await api.migrateWindowsCompatTool(games.map(g => g.appid), api.FOLLOW_STEAM_COMPAT, experimental);
  api.setWindowsCompatTool(experimental);
  assert.deepEqual(writes, [[1, experimental]]);
  api.setAutoApplyCompat(true);
  await api.sweepInstalledGames([...games, game(6)]);
  assert.deepEqual(writes, [[1, experimental], [6, experimental]]);
});

test("a named default round trip through Follow Steam restores its game pins", async () => {
  const { api, game, writes } = setup();
  const games = [game(1, experimental, 250), game(2, stable, 250)];
  api.configureCompatPolicy(experimental, true, games.map(g => g.appid), [experimental]);
  await api.migrateWindowsCompatTool(["1", "2"], experimental, api.FOLLOW_STEAM_COMPAT);
  await api.migrateWindowsCompatTool(["1", "2"], api.FOLLOW_STEAM_COMPAT, experimental);
  assert.deepEqual(writes, [[1, ""], [1, experimental]]);
});

test("named defaults still migrate matching pins and honor Apply to New Games", async () => {
  const { api, game, writes } = setup();
  game(1, stable, 250);
  api.configureCompatPolicy(stable, false, [], [experimental]);
  await api.migrateWindowsCompatTool(["1"], stable, experimental);
  await api.sweepInstalledGames([game(2)]);
  assert.deepEqual(writes, [[1, experimental]]);
});

test("single and bulk resets preserve a shortcut's Steam tool even when it matches the global Proton", async () => {
  const { api, game, writes, launchWrites } = setup();
  const shortcut = 1073741824;
  game(42, experimental, 250, shortcut);
  game(43, "lepton", 250, shortcut);
  game(44, experimental, 250);
  api.configureCompatPolicy(experimental, true, [], [experimental]);
  assert.equal(await api.resetCompatToolToDefault("42"), experimental);
  assert.equal(await api.resetCompatToolToDefault("43"), "lepton");
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, true, [], [experimental]);
  await api.resetAllGamePolicies(["42", "43", "44"]);
  assert.deepEqual(writes, [[44, ""]]);
  assert.deepEqual(launchWrites, [44]);
});

test("turning off automatic defaults and migrating a global tool leave shortcut pins intact", async () => {
  const { api, game, writes } = setup();
  const shortcut = 1073741824;
  const games = [
    { ...game(42, experimental, 250, shortcut), nonSteam: true },
    { ...game(43, "lepton", 250, shortcut), nonSteam: true },
  ];
  api.configureCompatPolicy(experimental, true, [], [experimental]);
  api.setAutoApplyCompat(false);
  await api.sweepInstalledGames(games);
  await api.migrateWindowsCompatTool(["42", "43"], experimental, stable);
  await api.resetAllGamePolicies(["42", "43"], ["42", "43"]);
  assert.deepEqual(writes, []);
  assert.equal(api.compatSelection(await api.resolveCompatState("42"), api.FOLLOW_STEAM_COMPAT), experimental);
  assert.equal(api.compatSelection(await api.resolveCompatState("43"), api.FOLLOW_STEAM_COMPAT), "lepton");
});

test("library watcher waits for initialization and local installs; wraps live signed shortcuts without changing their tools", async t => {
  const app = setup();
  app.appStore.m_bIsInitialized = false;
  app.api.configureCompatPolicy(experimental, true, [], [experimental]);
  const pending = app.game(1);
  pending.local.installed = false;
  app.game(4, stable, 0, 4);
  const off = app.api.registerLibraryWatcher(async () => ({ done: true }), () => {});
  t.after(off);
  await app.idle();
  assert.deepEqual(app.launchWrites, []);
  await assert.rejects(app.library.installedGames(), /unavailable/);
  app.appStore.m_bIsInitialized = true;
  await app.tick();
  assert.deepEqual(app.launchWrites, []);
  pending.local.installed = true;
  const shortcut = -365966572;
  app.game(shortcut, "lepton", 250, 1073741824);
  // Native app details use the unsigned ID while overview lookup may use the signed ID.
  app.details.set(shortcut >>> 0, app.details.get(shortcut));
  app.details.get(shortcut).strLaunchOptions = 'ABC="x y" %command% --custom';
  assert.deepEqual(Array.from(await app.library.installedGames(), (game: any) => game.appid), ["1", "3929000724"]);
  await app.tick();
  assert.deepEqual(app.launchWrites.sort((a, b) => a - b), [1, 3929000724]);
  assert.equal(app.launchOptions.get(3929000724), 'ABC="x y" /usr/libexec/armada/armada-game-launch %command% --custom');
  assert.deepEqual(app.writes, [[1, experimental]]);
  await app.tick();
  assert.equal(app.launchWrites.length, 2);
  app.game(9);
  await app.tick();
  assert.equal(app.launchWrites.at(-1), 9);
  assert.deepEqual(app.writes, [[1, experimental]]);
  await app.tick();
  assert.deepEqual(app.writes, [[1, experimental], [9, experimental]]);
});

test("dismount cancels pending detail bindings, ignores late callbacks and clears the library timer", async () => {
  const app = setup();
  app.game(1);
  app.details.delete(1);
  const off = app.api.registerLibraryWatcher(async () => ({ done: false }), () => {});
  await app.idle();
  const callback = [...app.listeners.get(1)!][0];
  assert.ok(callback);
  off();
  assert.equal(app.loops.size, 0);
  assert.equal(app.listeners.get(1)?.size, 0);
  callback({ strLaunchOptions: "--late" });
  await app.idle();
  assert.deepEqual(app.launchWrites, []);
});

test("dangling pins are repaired only from persisted Windows mappings, retaining saved tool choices", async () => {
  const app = setup();
  const missing = "removed-proton";
  for (const id of [1, 2, 3, 4, 5, 6, 7]) app.game(id, stable);
  app.game(2, "lepton", 0, 1073741824);
  app.game(3, stable, 250);
  app.appTools.set(5, ["per-app-runtime"]);
  app.api.configureCompatPolicy(missing, false, [], [experimental, stable], { 1: { steamCompatTool: missing } });
  const pins = { "0": "removed-steam-default", "1": missing, "2": missing, "3": missing, "4": "lepton", "5": "per-app-runtime", "6": "steamlinuxruntime_soldier" };
  const tools = [stable, experimental].map(id => ({ id, label: id }));
  const managed = app.library.readLibrary().managed;
  const active = () => true;
  const track = () => () => {};
  assert.equal(await app.api.reconcileToolPins(pins, tools, managed, active, track), true);
  assert.deepEqual(app.globalWrites, [experimental]);
  assert.deepEqual(app.writes, [[1, experimental]]);
  await app.api.reconcileToolPins({ "1": experimental }, [...tools, { id: missing, label: missing }], managed, active, track);
  assert.deepEqual(app.writes, [[1, experimental], [1, missing]]);
});

test("Follow Steam keeps a dangling pin until its own global mapping can be repaired", async () => {
  const app = setup();
  app.game(1);
  app.game(2, stable, 250);
  app.game(4, stable, 0, 4);
  app.api.configureCompatPolicy(app.api.FOLLOW_STEAM_COMPAT, true, [], [experimental, stable]);
  const pins = { "0": "removed-global", "1": "removed", "2": "removed", "4": "removed" };
  const tools = [stable, experimental].map(id => ({ id, label: id }));
  const managed = app.library.readLibrary().managed;
  const active = () => true;
  const track = () => () => {};
  app.setGlobalWriteAvailable(false);
  assert.equal(await app.api.reconcileToolPins(pins, tools, managed, active, track), false);
  assert.deepEqual(app.writes, []);
  app.setGlobalWriteAvailable(true);
  assert.equal(await app.api.reconcileToolPins(pins, tools, managed, active, track), true);
  assert.deepEqual(app.globalWrites, [experimental]);
  assert.deepEqual(app.writes, [[1, ""]]);
});

test("a newly declared Decky wrapper is removed from an already checked game's options", async t => {
  const app = setup();
  const wrapper = "/usr/libexec/armada/armada-game-launch";
  app.game(1);
  app.details.get(1).strLaunchOptions = '~/.lsfg %command% --label="a b"';
  const stop = app.api.registerLibraryWatcher(async () => ({ done: true }), () => {});
  t.after(stop);
  await app.idle();
  assert.equal(app.launchOptions.get(1), `~/.lsfg ${wrapper} %command% --label="a b"`);
  app.pluginWrappers.setPluginLaunchWrappers(["~/.lsfg"]);
  await app.tick();
  assert.equal(app.launchOptions.get(1), `${wrapper} %command% --label="a b"`);
  const writes = app.launchWrites.length;
  app.pluginWrappers.setPluginLaunchWrappers(["~/.lsfg"]);
  await app.tick();
  assert.equal(app.launchWrites.length, writes);
});

test("a persisted pin stays untouched while startup discovery fails asynchronously", async t => {
  const app = setup();
  app.game(1);
  app.api.configureCompatPolicy(experimental, true, [], [experimental]);
  let reject!: (reason: Error) => void;
  const waiting = new Promise((_resolve, fail) => { reject = fail; });
  const off = app.api.registerLibraryWatcher(async () => {
    await waiting;
    return { done: true };
  }, () => {});
  t.after(off);
  await app.idle();
  await app.tick();
  assert.deepEqual(app.writes, []);
  reject(new Error("Steam config unreadable"));
  await app.idle();
  assert.deepEqual(app.launchWrites, [1]);
  assert.deepEqual(app.writes, []);
});
