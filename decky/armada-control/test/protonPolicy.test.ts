import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultWindowsCompatTool,
  factoryDefaultTransition,
} from "../src/lib/protonPolicy.ts";

const tool = (id: string) => ({ id, label: id });
const experimental = "proton-experimental-arm64";
const stable = "proton_11-arm64";
const cachyos = "proton-cachyos-11.0-arm64";
const defaults = [experimental, stable, cachyos];
const tools = defaults.map(tool);

test("candidate order wins over Steam-reported tool order", () => {
  assert.equal(defaultWindowsCompatTool([
    tool(cachyos),
    tool(stable),
    tool(experimental),
  ], defaults), experimental);
});

test("missing candidates are skipped", () => {
  assert.equal(defaultWindowsCompatTool([
    tool(stable),
    tool(cachyos),
  ], defaults), stable);
});

test("a device-specific list can require CachyOS", () => {
  assert.equal(defaultWindowsCompatTool([
    tool(experimental),
    tool(cachyos),
  ], [cachyos]), cachyos);
});

test("no unavailable candidate is selected", () => {
  assert.equal(defaultWindowsCompatTool([
    tool("proton_experimental"),
    tool("proton-stable"),
  ], defaults), "");
});

test("legacy factory default transitions from CachyOS", () => {
  assert.deepEqual(
    factoryDefaultTransition(undefined, true, "", defaults, tools),
    { oldTool: cachyos, newTool: experimental },
  );
  assert.deepEqual(
    factoryDefaultTransition(undefined, true, "", [cachyos], tools),
    { oldTool: cachyos, newTool: cachyos },
  );
});

test("stored factory default is used for later transitions", () => {
  assert.deepEqual(
    factoryDefaultTransition(undefined, true, stable, defaults, tools),
    { oldTool: stable, newTool: experimental },
  );
});

test("factory transition requires trusted state and a resolved implicit default", () => {
  assert.equal(factoryDefaultTransition(cachyos, true, stable, defaults, tools), null);
  assert.equal(factoryDefaultTransition(undefined, false, stable, defaults, tools), null);
  assert.equal(factoryDefaultTransition(undefined, true, stable, [], tools), null);
  assert.equal(factoryDefaultTransition(undefined, true, experimental, defaults, [tool(stable)]), null);
  assert.equal(factoryDefaultTransition(undefined, true, cachyos, defaults, [tool(stable)]), "wait");
});
