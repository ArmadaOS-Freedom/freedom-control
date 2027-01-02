import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { act, create } from "react-test-renderer";
import * as steamSettingWrites from "../src/lib/steamSettingWrites.ts";
import { loadModule } from "./helpers/loadModule.ts";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function setup(options: {
  read?: (appid: number) => Promise<string>;
  failReset?: boolean;
  lagWrites?: boolean;
  slowWrite?: (value: string) => Promise<void>;
  savedTool?: string;
  nativeTool?: string;
  drivers?: { id: string; label: string; version: string }[];
} = {}) {
  const games = [{ appid: "7", name: "First game" }, { appid: "8", name: "Second game" }];
  const stored = new Map([[7, "Default"], [8, "Default"]]);
  const writes: Array<[number, string]> = [];
  let modal: any, tree: any, configSnapshot: any;
  let nativeTool = options.nativeTool ?? "proton";
  const detailsListeners = new Set<(details: unknown) => void>();
  const notifyDetails = () => detailsListeners.forEach(listener => listener({ strCompatToolName: nativeTool }));
  const noop = async () => {};
  const intervals = new Set<() => void>();
  let globalResolution = "Native";
  const globalWrites: string[] = [];
  const fakeWindow = { SteamClient: { Apps: {
    GetResolutionOverrideForApp: options.read ?? (async (appid: number) => stored.get(appid) ?? "Default"),
    RegisterForAppDetails(_appid: number, listener: (details: unknown) => void) {
      detailsListeners.add(listener);
      return { unregister: () => detailsListeners.delete(listener) };
    },
    async SetAppResolutionOverride(appid: number, value: string) {
      if (options.failReset && value === "Default") throw Error("reset failed");
      writes.push([appid, value]);
      if (options.slowWrite) await options.slowWrite(value);
      if (!options.lagWrites) stored.set(appid, value);
    },
  } }, settingsStore: {
    GetClientSetting: () => [globalResolution, (value: string) => {
      globalWrites.push(value);
      if (!options.lagWrites) globalResolution = value;
      return options.slowWrite?.(value);
    }],
  }, setInterval: (callback: () => void) => { intervals.add(callback); return callback; },
    clearInterval: (callback: () => void) => { intervals.delete(callback); } };
  const widgets = Object.fromEntries(["ButtonRow", "ControlRow", "SelectEdit", "SliderEdit", "ToggleRow"].map(name => [name, name]));
  const ui = Object.fromEntries(["Focusable", "TextField", "DialogBody", "DialogButton", "DialogControlsSection", "DialogFooter", "Dropdown", "Field", "PanelSection"].map(name => [name, name]));
  const i18n = { t: (key: string) => key, translateLabel: (label: string) => label, getCurrentLocale: () => "en" };
  const settings = loadModule("lib/steamSettings.ts", { "./steamSettingWrites.ts": steamSettingWrites }, { window: fakeWindow });
  const react = { react: React, "react/jsx-runtime": jsxRuntime };
  const { GameResolutionEdit } = loadModule("components/GameResolutionEdit.tsx", {
    ...react, "@decky/ui": ui, "./widgets": widgets, "../i18n": i18n, "../lib/steamSettings": settings,
  });
  const { Compatibility } = loadModule("tabs/Compatibility.tsx", {
    ...react,
    "@decky/ui": { ...ui, showModal: (next: any) => { modal = next; } },
    "../backend": { getCompatMappedAppids: async () => [], reapplyPerf: noop, restartGameMode: noop, saveCompatApplied: noop },
    "../components/widgets": widgets,
    "../components/ArmadaModalRoot": { ArmadaModalRoot: "ArmadaModalRoot" },
    "../components/SteamNavigation": { SteamNavigation: "SteamNavigation" },
    "../components/GameResolutionEdit": { GameResolutionEdit },
    "../components/GameMaintenance": { GameMaintenanceButton: () => null },
    "../i18n": i18n,
    "../lib/envPresets": { findPreset: () => undefined, localized: (value: any) => value, resolveEnvValues: () => ({}) },
    "../lib/steamSettings": settings,
    "../lib/util": { clone: (value: any) => JSON.parse(JSON.stringify(value)) },
    "../lib/schedulerSelection": { normalizeSchedulerSelection: (value: any) => value || "" },
    "../lib/games": { availableGames: () => [...games], gameDisplayName: (game: any) => game.name },
    "../lib/steamCompat": {
      FOLLOW_STEAM_COMPAT: "follow", USE_DEFAULT_COMPAT: "default",
      defaultWindowsCompatTool: () => "proton",
      compatSelection: (state: { tool: string } | null) => !state?.tool ? "follow" : state.tool === "proton" ? "default" : state.tool,
      getProtonTools: async () => [{ id: "proton", label: "Proton" }, { id: "preview", label: "Preview" }], getAppCompatTools: async () => [],
      handledGameAppids: () => [], resolveCompatState: async () => ({ tool: nativeTool, priority: nativeTool ? 250 : 0 }),
      resolveProfileAppids: async (ids: string[]) => ids, resetCompatToolToDefault: async () => "follow",
      resetLaunchOptionsForGame: noop, resetAllGamePolicies: noop,
      markCompatHandled: () => {}, migrateWindowsCompatTool: noop,
      setAutoApplyCompat: () => {}, setGameCompatChoice: () => {}, setWindowsCompatTool: () => {}, specifyCompatTool: noop,
    },
  }, { window: fakeWindow });
  const initialConfig = {
    game: null, installedGames: games, tweaks: { global: {}, games: options.savedTool ? {
      7: { name: "First game", steamCompatTool: options.savedTool, env: { CUSTOM: "1" } },
    } : {} },
    fexProfiles: { default: { label: "Default", config: {} } }, perf: {}, turnipDrivers: options.drivers ?? [], envPresets: [],
  };
  const library = { value: games, error: null, loading: false, refresh: noop };
  const onBackChange = () => {};
  function Wrapper() {
    const [config, setConfig] = React.useState(initialConfig);
    configSnapshot = config;
    return React.createElement(Compatibility, { config, setConfig, flushTweaks: noop, library, onBackChange });
  }
  await act(async () => { tree = create(React.createElement(Wrapper)); });
  const nodes = (name: string) => tree.root.findAllByType(name);
  const resolution = () => nodes("SelectEdit").find((node: any) => node.props.label === "compatibility.gameResolution");
  const button = (text: string) => nodes("ButtonRow").find((node: any) => node.props.children === text);
  const settle = async (callback?: () => void) => {
    await act(async () => { callback?.(); await new Promise(resolve => setImmediate(resolve)); });
  };
  return {
    stored, writes, globalWrites, nodes, resolution, button, settle,
    publishGlobal: (value: string) => { globalResolution = value; },
    publishTool: (value: string) => settle(() => { nativeTool = value; notifyDetails(); }),
    tool: () => nodes("SelectEdit").find((node: any) => node.props.label === "compatibility.tool")?.props.value,
    gameSettings: () => configSnapshot.tweaks.games[7],
    globalSettings: () => configSnapshot.tweaks.global,
    refresh: () => settle(() => { intervals.forEach(callback => callback()); }),
    defaults: () => settle(() => { button("gameSettings.editDefaults").props.onClick(); }),
    open: (appid = "7") => settle(() => { nodes("SelectEdit")[0].props.onChange(appid); }),
    back: () => settle(() => { button("gameLibrary.back").props.onClick(); }),
    choose: (value: string) => settle(() => { resolution().props.onChange(value); }),
    type: (index: number, value: string) => settle(() => { nodes("TextField")[index].props.onChange({ target: { value } }); }),
    async reset() {
      await settle(() => { button("common.resetToDefault").props.onClick(); });
      await settle(() => { modal.props.onConfirm(); });
    },
    close: () => settle(() => { tree.unmount(); }),
  };
}

test("ChromaVK can be selected globally and inherited or overridden per game", async t => {
  const app = await setup({ drivers: [
    { id: "stable", label: "Stable", version: "26.3.1" },
    { id: "user:chromavk", label: "ChromaVK", version: "27.0.0-devel" },
  ] });
  t.after(app.close);
  const picker = () => app.nodes("SelectEdit").find((node: any) => node.props.label === "compatibility.vulkanDriver");
  const choose = (id: string) => app.settle(() => picker().props.onChange(id));
  const showsChromaNote = () => app.nodes("div").some((node: any) => node.props.children === "compatibility.chromaVkNote");
  await app.defaults();
  await app.settle(() => app.button("compatibility.drivers").props.onClick());
  assert.ok(picker().props.options.some((option: any) =>
    option.data === "user:chromavk" && option.label === "ChromaVK (27.0.0-devel)"));
  await choose("user:chromavk");
  assert.equal(app.globalSettings().turnipDriver, "user:chromavk");
  assert.ok(showsChromaNote());
  await app.back();
  await app.open();
  if (!picker()) await app.settle(() => app.button("compatibility.drivers").props.onClick());
  assert.equal(picker().props.value, "");
  assert.ok(showsChromaNote());
  await choose("stable");
  assert.equal(app.gameSettings().turnipDriver, "stable");
  assert.ok(!showsChromaNote());
  await choose("");
  assert.equal(app.gameSettings().turnipDriver, undefined);
  assert.equal(app.globalSettings().turnipDriver, "user:chromavk");
  assert.ok(showsChromaNote());
});

test("game resolution stays locked until its initial read completes", async t => {
  const read = deferred<string>();
  const app = await setup({ read: () => read.promise });
  t.after(app.close);
  await app.open();
  assert.equal(app.resolution().props.disabled, true);
  await app.choose("custom");
  assert.equal(app.nodes("TextField").length, 0);
  assert.deepEqual(app.writes, []);
  await app.settle(() => read.resolve("1920x1080"));
  assert.equal(app.resolution().props.disabled, false);
  await app.choose("custom");
  assert.deepEqual(app.nodes("TextField").map((node: any) => node.props.value), ["1920", "1080"]);
});

test("failed resolution reads unlock the current game and report the error", async t => {
  const read = deferred<string>();
  const app = await setup({ read: () => read.promise });
  t.after(app.close);
  await app.open();
  await app.settle(() => read.reject(Error("read failed")));
  assert.equal(app.resolution().props.disabled, false);
  assert.ok(app.nodes("Field").some((node: any) => node.props.description === "compatibility.resolutionUnavailable"));
  await app.choose("Native");
  assert.deepEqual(app.writes, [[7, "Native"]]);
});

test("late reads from another game neither unlock nor overwrite the selected game", async t => {
  const first = deferred<string>(), second = deferred<string>();
  const app = await setup({ read: appid => appid === 7 ? first.promise : second.promise });
  t.after(app.close);
  await app.open();
  await app.back();
  await app.open("8");
  await app.settle(() => first.resolve("1920x1080"));
  assert.equal(app.resolution().props.disabled, true);
  await app.settle(() => second.resolve("960x432"));
  assert.equal(app.resolution().props.disabled, false);
  assert.deepEqual(app.nodes("TextField").map((node: any) => node.props.value), ["960", "432"]);
  assert.deepEqual(app.writes, []);
});

test("resetting an already-default game discards its unsaved custom resolution", async t => {
  const app = await setup();
  t.after(app.close);
  await app.open();
  await app.choose("custom");
  await app.type(0, "960"); await app.type(1, "432");
  assert.equal(app.button("common.save").props.disabled, false);
  await app.reset();
  assert.equal(app.resolution().props.value, "Default");
  assert.equal(app.nodes("TextField").length, 0);
  assert.deepEqual(app.writes, [[7, "Default"]]);
  await app.choose("custom");
  assert.deepEqual(app.nodes("TextField").map((node: any) => node.props.value), ["", ""]);
  assert.equal(app.button("common.save").props.disabled, true);
});

test("per-game and global resolution stay optimistic during bursts and reconcile later Steam edits", async t => {
  for (const global of [false, true]) {
    const firstWrite = deferred<void>();
    const app = await setup({ lagWrites: true, slowWrite: value => value === "1920x1080" ? firstWrite.promise : Promise.resolve() });
    t.after(app.close);
    if (global) await app.defaults(); else await app.open();
    await app.choose("1920x1080");
    assert.equal(app.resolution().props.value, "1920x1080");
    await app.choose("960x540");
    assert.equal(app.resolution().props.value, "960x540");
    await app.refresh();
    assert.equal(app.resolution().props.value, "960x540");
    await app.settle(() => firstWrite.resolve());
    assert.deepEqual(global ? app.globalWrites : app.writes.map(([, value]) => value), ["1920x1080", "960x540"]);
    const publish = global ? app.publishGlobal : (value: string) => app.stored.set(7, value);
    publish("1920x1080");
    await app.refresh();
    assert.equal(app.resolution().props.value, "960x540");
    publish("960x432");
    await app.refresh();
    assert.equal(app.resolution().props.value, "custom");
    assert.deepEqual(app.nodes("TextField").map((node: any) => node.props.value), ["960", "432"]);
    publish("1920x1080");
    await app.refresh();
    assert.equal(app.resolution().props.value, "1920x1080");
  }
});

test("Steam compatibility changes update an existing profile without losing repair choices on first read", async t => {
  const app = await setup({ savedTool: "missing-proton" });
  t.after(app.close);
  await app.open();
  assert.equal(app.tool(), "default");
  assert.equal(app.gameSettings().steamCompatTool, "missing-proton");
  await app.publishTool("preview");
  assert.equal(app.tool(), "preview");
  assert.equal(app.gameSettings().steamCompatTool, "preview");
  await app.publishTool("");
  assert.equal(app.tool(), "follow");
  assert.equal(app.gameSettings().steamCompatTool, "follow");
  assert.deepEqual(app.gameSettings().env, { CUSTOM: "1" });
});

test("a Steam compatibility edit made before opening the panel updates an existing profile", async t => {
  const app = await setup({ savedTool: "proton", nativeTool: "preview" });
  t.after(app.close);
  await app.open();
  assert.equal(app.tool(), "preview");
  assert.equal(app.gameSettings().steamCompatTool, "preview");
});

test("resetting during a read prevents the pre-reset value from returning", async t => {
  const stale = deferred<string>();
  let reads = 0;
  const app = await setup({ read: async () => ++reads === 1 ? stale.promise : "Default" });
  t.after(app.close);
  await app.open();
  await app.reset();
  await app.settle(() => stale.resolve("1920x1080"));
  assert.equal(app.resolution().props.value, "Default");
  assert.equal(app.resolution().props.disabled, false);
  assert.equal(app.nodes("TextField").length, 0);
});

test("failed resets retain the custom resolution draft for retry", async t => {
  const app = await setup({ failReset: true });
  t.after(app.close);
  await app.open();
  await app.choose("custom");
  await app.type(0, "960"); await app.type(1, "432");
  await app.reset();
  assert.deepEqual(app.nodes("TextField").map((node: any) => node.props.value), ["960", "432"]);
  assert.equal(app.button("common.save").props.disabled, false);
  assert.deepEqual(app.writes, []);
});
