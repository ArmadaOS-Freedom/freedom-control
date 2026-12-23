import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./helpers/loadModule.ts";

const loadWrappers = () => loadModule("lib/pluginLaunchWrappers.ts", {}) as typeof import("../src/lib/pluginLaunchWrappers.ts");
const tick = () => new Promise(resolve => setImmediate(resolve));

test("remove declared wrapper words, not lookalikes, quoted values, or prior commands", () => {
  const api = loadWrappers();
  const wrapper = "/usr/libexec/armada/armada-game-launch";
  const input = `echo ~/.lsfg; LABEL="a; ~/.lsfg b" '~/.lsfg' ${wrapper} "/home/armada/.lsfg" `;
  assert.equal(api.stripPluginLaunchWrappers(input), input);
  api.setPluginLaunchWrappers(["~/.lsfg", "/home/armada/.lsfg"]);
  assert.equal(api.stripPluginLaunchWrappers(input), `echo ~/.lsfg; LABEL="a; ~/.lsfg b" ${wrapper} `);
  for (const prefix of [`NOTE=~/.lsfg ${wrapper} `, `~/.lsfg-extra ${wrapper} `, `ls ~/.lsfg; ${wrapper} `]) {
    assert.equal(api.stripPluginLaunchWrappers(prefix), prefix);
  }
  const revision = api.pluginWrapperRevision();
  api.setPluginLaunchWrappers(["/home/armada/.lsfg", "~/.lsfg"]);
  assert.equal(api.pluginWrapperRevision(), revision);
  api.setPluginLaunchWrappers([]);
  assert.equal(api.pluginWrapperRevision(), revision);
  assert.equal(api.stripPluginLaunchWrappers(input), input);
});

test("Decky import refreshes wrapper declarations and unload detaches the listener", async () => {
  const api = loadWrappers();
  const listeners = new Map<string, () => void>();
  const read = async () => tokens;
  let tokens: string[] = [];
  const stop = api.watchPluginLaunchWrappers(read, {
    addEventListener(event, callback) { listeners.set(event, callback); },
    removeEventListener(event, callback) { assert.equal(listeners.get(event), callback); listeners.delete(event); },
  });
  await tick();
  const notify = listeners.get("loader/import_plugin")!;
  assert.equal(api.pluginWrapperRevision(), 0);
  tokens = ["~/.lsfg"];
  notify();
  await tick();
  assert.equal(api.pluginWrapperRevision(), 1);
  assert.equal(api.stripPluginLaunchWrappers("~/.lsfg "), "");
  tokens = ["~/other"];
  notify();
  stop();
  await tick();
  assert.equal(listeners.size, 0);
  assert.equal(api.pluginWrapperRevision(), 1);
});

test("an earlier read cannot replace newer declarations", async () => {
  const api = loadWrappers();
  const pending: Array<(paths: string[]) => void> = [];
  let refresh: () => void = () => {};
  const stop = api.watchPluginLaunchWrappers(() => new Promise(resolve => pending.push(resolve)), {
    addEventListener(_event, callback) { refresh = callback; },
    removeEventListener() {},
  });
  refresh();
  pending[1](["~/.lsfg"]);
  await tick();
  pending[0]([]);
  await tick();
  assert.equal(api.stripPluginLaunchWrappers("~/.lsfg "), "");
  stop();
});
