import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import test from "node:test";
import { configChanges } from "../src/lib/configPatch.ts";
import { reconcileSavedConfig } from "../src/lib/configReconcile.ts";
import { queueConfigSave, registerPendingConfigSave, waitForPendingSaves } from "../src/lib/configSaveQueue.ts";

test("queued edits after switching games restore their own field and keep newer records from disk", async () => {
  const initial = { global: { frameRate: 90 }, games: { "100": { enabled: true } } };
  const original = { global: { ...initial.global }, games: { "100": { enabled: false } } };
  const latest = { ...initial, games: { ...initial.games, "200": { enabled: true } } };
  const stored = { ...original, games: { ...original.games, "300": { enabled: true } } };
  const after = reconcileSavedConfig(original, stored, latest);
  assert.deepEqual(configChanges(stored, after), [
    { path: ["games", "100", "enabled"], value: true },
    { path: ["games", "200", "enabled"], value: true },
  ]);
  assert.deepEqual(after.games["300"], { enabled: true });
});

test("reopening waits for a pending write and failed transactions do not block later saves", async () => {
  const owner = {};
  const steps: string[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = queueConfigSave(async () => {
    steps.push("first");
    await gate;
    throw new Error("failed");
  });
  const failed = assert.rejects(first, /failed/);
  registerPendingConfigSave(owner, () => {
    registerPendingConfigSave(owner, null);
    void queueConfigSave(async () => { steps.push("second"); });
  });
  const reopened = waitForPendingSaves().then(() => { steps.push("read"); });
  await Promise.resolve();
  assert.deepEqual(steps, ["first"]);
  release();
  await Promise.all([failed, reopened]);
  assert.deepEqual(steps, ["first", "second", "read"]);
});

test("a manual flush queued behind a failed automatic save retries the unsaved edit", async () => {
  const src = readFileSync(new URL("../src/hooks/useDebouncedSave.ts", import.meta.url), "utf8");
  const module = { exports: {} as any };
  const refs: { current: unknown }[] = [];
  const effects: { deps: unknown[]; cancel?: () => void }[] = [];
  let ref = 0;
  let effect = 0;
  let nextTimer = 0;
  const timers = new Map<number, () => void>();
  const react = {
    useCallback: (fn: unknown) => fn,
    useRef(initial: unknown) {
      const index = ref++;
      return refs[index] ?? (refs[index] = { current: initial });
    },
    useEffect(fn: () => (() => void) | undefined, deps: unknown[]) {
      const index = effect++;
      const before = effects[index];
      if (before?.deps.length === deps.length && deps.every((dep, i) => dep === before.deps[i])) return;
      before?.cancel?.();
      effects[index] = { deps, cancel: fn() };
    },
  };
  runInNewContext(ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports: module.exports,
    require(name: string) {
      if (name === "react") return react;
      if (name === "../lib/configSaveQueue") return { queueConfigSave, registerPendingConfigSave };
      if (name === "../lib/configReconcile") return { reconcileSavedConfig };
      throw new Error(name);
    },
    window: {
      setTimeout(fn: () => void) { timers.set(++nextTimer, fn); return nextTimer; },
      clearTimeout(timer: number) { timers.delete(timer); },
    },
  });

  const original = { global: { enabled: false }, games: {} };
  const next = { global: { enabled: true }, games: {} };
  const snapshot = { current: JSON.stringify(original) };
  let config = { tweaks: original };
  let failFirst: (error: Error) => void = () => {};
  let beganFirst: () => void = () => {};
  const pendingFailure = new Promise<never>((_, reject) => { failFirst = reject; });
  const saving = new Promise<void>((resolve) => { beganFirst = resolve; });
  const attempts: boolean[] = [];
  const errors: unknown[] = [];

  const render = () => {
    ref = effect = 0;
    return module.exports.useDebouncedSave({
      config,
      field: "tweaks",
      snapshot,
      setConfig: (apply: (current: typeof config) => typeof config) => { config = apply(config); },
      onError: (error: unknown) => errors.push(error),
      save: (tweaks: typeof original) => {
        attempts.push(tweaks.global.enabled);
        if (attempts.length === 1) {
          beganFirst();
          return pendingFailure;
        }
        return Promise.resolve({ tweaks });
      },
    });
  };

  render();
  config = { tweaks: next };
  const flush = render();
  [...timers.values()][0]();
  await saving;
  const manual = flush();
  failFirst(new Error("first save failed"));
  await manual;
  assert.deepEqual(attempts, [true, true]);
  assert.equal(snapshot.current, JSON.stringify(next));
  assert.equal(errors.length, 1);
});
