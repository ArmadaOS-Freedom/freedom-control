import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { act, create } from "react-test-renderer";
import * as steamSettings from "../src/lib/steamSettings.ts";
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
} = {}) {
  const games = [{ appid: "7", name: "First game" }, { appid: "8", name: "Second game" }];
  const stored = new Map([[7, "Default"], [8, "Default"]]);
  const writes: Array<[number, string]> = [];
  let modal: any, tree: any;
  const noop = async () => {};
  const fakeWindow = { SteamClient: { Apps: {
    SetAppResolutionOverride(appid: number, value: string) {
      if (options.failReset && value === "Default") throw Error("reset failed");
      writes.push([appid, value]);
      stored.set(appid, value);
    },
  } } };
  const widgets = Object.fromEntries(["ButtonRow", "ControlRow", "SelectEdit", "SliderEdit", "ToggleRow"].map(name => [name, name]));
  const ui = Object.fromEntries(["Focusable", "TextField", "DialogBody", "DialogButton", "DialogControlsSection", "DialogFooter", "Dropdown", "Field", "PanelSection"].map(name => [name, name]));
  const i18n = { t: (key: string) => key, translateLabel: (label: string) => label, getCurrentLocale: () => "en" };
  const settings = {
    ...steamSettings,
    getAppResolution: options.read ?? (async (appid: number) => stored.get(appid) ?? "Default"),
    getGlobalResolution: () => "Native",
    initializeGlobalResolution: async () => "Native",
    setGlobalResolution: async (value: string) => value,
  };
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
      defaultWindowsCompatTool: () => "proton", compatSelection: () => "follow",
      getProtonTools: async () => [], getAppCompatTools: async () => [],
      handledGameAppids: () => [], resolveCompatState: async () => ({}),
      resolveProfileAppids: async (ids: string[]) => ids, resetCompatToolToDefault: async () => "follow",
      resetLaunchOptionsForGame: noop, resetAllGamePolicies: noop,
      markCompatHandled: () => {}, migrateWindowsCompatTool: noop,
      setAutoApplyCompat: () => {}, setGameCompatChoice: () => {}, setWindowsCompatTool: () => {}, specifyCompatTool: noop,
    },
  }, { window: fakeWindow });
  const initialConfig = {
    game: null, installedGames: games, tweaks: { global: {}, games: {} },
    fexProfiles: { default: { label: "Default", config: {} } }, perf: {}, turnipDrivers: [], envPresets: [],
  };
  const library = { value: games, error: null, loading: false, refresh: noop };
  const onBackChange = () => {};
  function Wrapper() {
    const [config, setConfig] = React.useState(initialConfig);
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
    stored, writes, nodes, resolution, button, settle,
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
