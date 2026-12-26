import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

import * as protonPolicy from "../src/lib/protonPolicy.ts";
import * as compatTools from "../src/lib/compatTools.ts";

const experimental = "proton-experimental-arm64";
const stable = "proton_11-arm64";
const source = readFileSync(new URL("../src/lib/steamCompat.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function setup(tools = [experimental, stable]) {
  const details = new Map<number, any>();
  const types = new Map<number, number>();
  const listeners = new Map<number, Set<(value: any) => void>>();
  const writes: Array<[number, string]> = [];
  const launchWrites: number[] = [];
  let onDownloads: (paused: boolean, items: any[]) => void;
  let flush: (() => void) | undefined;
  const exports: any = {};
  runInNewContext(compiled, {
    exports,
    require: (id: string) => {
      if (id === "./protonPolicy") return protonPolicy;
      if (id === "./compatTools") return compatTools;
      if (id === "./compatManager") return {
        getCompatManagerTools: async () => { throw new Error("Discovery unavailable"); },
      };
      throw new Error(`Unexpected import: ${id}`);
    },
    window: {
      setTimeout: (cb: () => void, ms: number) => {
        if (ms === 1500 && cb.name === "flush") { flush = cb; return 1; }
        return setTimeout(cb, ms);
      }, clearTimeout, setInterval, clearInterval,
      appStore: { GetAppOverviewByAppID: (appid: number) => ({ app_type: types.get(appid) ?? 1 }) },
      SteamClient: {
        Downloads: { RegisterForDownloadItems: (cb: typeof onDownloads) => { onDownloads = cb; } },
        Settings: { GetGlobalCompatTools: async () => tools.map((name) => ({ name })) },
        Apps: {
          RegisterForAppDetails: (appid: number, callback: (value: any) => void) => {
            const callbacks = listeners.get(appid) || new Set();
            listeners.set(appid, callbacks);
            callbacks.add(callback);
            callback(details.get(appid));
            return { unregister: () => callbacks.delete(callback) };
          },
          SpecifyCompatTool: async (appid: number, name: string) => {
            writes.push([appid, name]);
            const current = details.get(appid);
            current.strCompatToolName = name || stable;
            current.nCompatToolPriority = name ? 250 : 0;
            for (const callback of listeners.get(appid) || []) callback(current);
          },
          SetAppLaunchOptions: async (appid: number) => { launchWrites.push(appid); },
        },
      },
    },
  });
  function game(appid: number, tool = stable, priority = 0, type = 1) {
    types.set(appid, type);
    details.set(appid, { strCompatToolName: tool, nCompatToolPriority: priority });
    return { appid: String(appid) };
  }
  async function download(appid: number) {
    onDownloads(false, [{ item_data: [{ appid }] }]);
    assert.ok(flush);
    await flush();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { api: exports as typeof import("../src/lib/steamCompat.ts"), game, writes, launchWrites, download };
}

test("a factory change revisits unbound games without migrating any existing pins", async () => {
  const armada = "armada-proton";
  const { api, game, writes } = setup([stable, experimental, armada]);
  const games = [game(1), game(2, experimental, 250), game(3, stable, 250), game(4, "steamlinuxruntime"),
    game(5), { ...game(6), nonSteam: true }, game(7, stable, 0, 4)];
  api.configureCompatPolicy(undefined, true, ["1", "2", "3", "4"], [armada, experimental, stable]);
  assert.equal(await api.sweepInstalledGames(games, experimental), armada);
  assert.deepEqual(writes.sort(), [[1, armada], [5, armada]]);
  assert.equal(await api.sweepInstalledGames(games, armada), undefined);
  assert.equal(writes.length, 2);
});

test("saved pins survive an upgrade even when Steam reports a fallback at low priority", async () => {
  const { api, game, writes, download } = setup([experimental, stable, "armada-proton"]);
  const games = [game(1, stable, 0), game(2, experimental, 75), game(3)];
  api.configureCompatPolicy(undefined, true, ["2"], ["armada-proton", experimental], ["1", "2"]);
  api.registerDownloadWatcher(() => {}, async () => ["1", "2"]);
  await download(1);
  assert.deepEqual(writes, []);
  await api.sweepInstalledGames(games, experimental);
  assert.deepEqual(writes, [[3, "armada-proton"]]);
});

test("downloads recheck removed and newly added Steam pins before writing a default", async () => {
  const armada = "armada-proton";
  const { api, game, writes, download } = setup([stable, armada]);
  game(1);
  game(2);
  api.configureCompatPolicy(undefined, true, ["1"], [armada], ["1"]);
  // Steam now has a pin to a missing tool for game 2 and has removed the one for game 1.
  api.registerDownloadWatcher(() => {}, async () => ["2"]);
  await download(2);
  assert.deepEqual(writes, []);
  await download(1);
  assert.deepEqual(writes, [[1, armada]]);
});

test("a failed pin lookup still sets launch options but does not guess a Proton binding", async () => {
  const { api, game, writes, launchWrites, download } = setup();
  game(1);
  api.configureCompatPolicy(undefined, true, [], [experimental]);
  api.registerDownloadWatcher(() => {}, async () => { throw new Error("Steam config unreadable"); });
  await download(1);
  assert.deepEqual(writes, []);
  assert.deepEqual(launchWrites, [1]);
});

test("startup sweep refreshes both newly saved and removed pins before choosing a default", async () => {
  const armada = "armada-proton";
  const { api, game, writes } = setup([stable, armada]);
  const games = [game(1), game(2)];
  api.configureCompatPolicy(undefined, true, ["1"], [armada], ["1"]);
  await api.sweepInstalledGames(games, armada, async () => ["2"]);
  assert.deepEqual(writes, [[1, armada]]);
});

test("startup scan preserves pins when the read fails and can recover on download", async () => {
  const { api, game, writes, launchWrites, download } = setup();
  const games = [game(1)];
  api.configureCompatPolicy(undefined, true, ["1"], [experimental], ["1"]);
  const changed = await api.sweepInstalledGames(games, "armada-proton", async () => { throw new Error("cannot load pins"); });
  assert.equal(changed, undefined);
  assert.deepEqual(writes, []);
  assert.deepEqual(launchWrites, [1]);
  api.registerDownloadWatcher(() => {}, async () => []);
  await download(1);
  assert.deepEqual(writes, [[1, experimental]]);
});

test("overlapping startup and download refreshes preserve a newly saved pin", async () => {
  const { api, game, download, writes } = setup();
  const games = [game(1)];
  api.configureCompatPolicy(undefined, true, [], [experimental]);
  let finish!: (ids: string[]) => void;
  const reply = new Promise<string[]>((resolve) => { finish = resolve; });
  let reads = 0;
  const readPins = () => { reads++; return reply; };
  api.registerDownloadWatcher(() => {}, readPins);
  const scan = api.sweepInstalledGames(games, "", readPins);
  const batch = download(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  finish(["1"]);
  await Promise.all([scan, batch]);
  assert.deepEqual(writes, []);
});

test("factory defaults respect explicit preferences, disabled automation and unavailable tools", async () => {
  const followSteam = setup().api.FOLLOW_STEAM_COMPAT;
  for (const [choice, enabled, expected] of [[undefined, true, experimental], [stable, true, stable],
    [undefined, false, ""], [followSteam, true, ""]] as const) {
    const { api, game, writes } = setup();
    api.configureCompatPolicy(choice, enabled, ["1"], ["armada-proton", experimental, stable]);
    await api.sweepInstalledGames([game(1, experimental, 250), game(2)], "armada-proton");
    assert.deepEqual(writes, expected ? [[2, expected]] : []);
  }
});

test("global Follow Steam leaves new games and existing overrides alone, while adding the launch wrapper", async () => {
  const { api, game, writes, launchWrites } = setup();
  api.configureCompatPolicy(api.FOLLOW_STEAM_COMPAT, true, [], [experimental]);
  await api.sweepInstalledGames([game(1), game(2, experimental, 250), game(3, "steamlinuxruntime")]);
  assert.deepEqual(writes, []);
  assert.deepEqual(launchWrites.sort(), [1, 2, 3]);
  assert.deepEqual(Array.from(api.handledGameAppids()), ["1", "2", "3"]);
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
