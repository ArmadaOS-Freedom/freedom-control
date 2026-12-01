import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import test from "node:test";
import { applyConfigChanges, configChanges } from "../src/lib/configPatch.ts";
import type { ConfigPatch } from "../src/lib/configPatch.ts";
import { queueConfigSave, registerPendingConfigSave, waitForPendingSaves } from "../src/lib/configSaveQueue.ts";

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

function createSaver<T>(initial: T, save: (changes: ConfigPatch[]) => Promise<T>) {
  const src = readFileSync(new URL("../src/hooks/useDebouncedSave.ts", import.meta.url), "utf8");
  const module = { exports: {} as { useDebouncedSave: (options: {
    save: (changes: ConfigPatch[]) => Promise<T>;
    applySaved: (value: T) => void;
    onError: (error: unknown) => void;
  }) => { record: (before: T, after: T) => void; flush: () => Promise<void> } } };
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  runInNewContext(ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports: module.exports,
    require(name: string) {
      if (name === "react") return {
        useCallback: (fn: unknown) => fn,
        useRef: (current: unknown) => ({ current }),
        useEffect: (run: () => unknown) => run(),
      };
      if (name === "../lib/configSaveQueue") return { queueConfigSave, registerPendingConfigSave };
      if (name === "../lib/configPatch") return { applyConfigChanges, configChanges };
      throw new Error(name);
    },
    window: {
      setTimeout(fn: () => void) { timers.set(++nextTimer, fn); return nextTimer; },
      clearTimeout(timer: number) { timers.delete(timer); },
    },
  });

  let displayed = initial;
  const errors: unknown[] = [];
  const saver = module.exports.useDebouncedSave({
    save,
    applySaved: (next) => { displayed = next; },
    onError: (error) => errors.push(error),
  });
  return {
    edit: (action: (before: T) => T) => {
      const before = displayed;
      displayed = action(before);
      saver.record(before, displayed);
    },
    displayed: () => displayed,
    runTimer: () => { [...timers.values()][0]?.(); },
    flush: saver.flush,
    errors,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("a manual flush queued behind a failed automatic save retries the unsaved edit", async () => {
  const original = { enabled: false };
  const failedWrite = deferred<typeof original>();
  const started = deferred<void>();
  let attempts = 0;
  const saver = createSaver(original, (changes) => {
    assert.deepEqual(JSON.parse(JSON.stringify(changes)), [{ path: ["enabled"], value: true }]);
    attempts += 1;
    if (attempts === 1) {
      started.resolve();
      return failedWrite.promise;
    }
    return Promise.resolve(applyConfigChanges(original, changes));
  });
  saver.edit((value) => ({ ...value, enabled: true }));
  saver.runTimer();
  await started.promise;
  const manual = saver.flush();
  failedWrite.reject(new Error("first save failed"));
  await manual;
  assert.equal(attempts, 2);
  assert.deepEqual(saver.displayed(), { enabled: true });
  assert.equal(saver.errors.length, 1);
});

test("explicit queued edits preserve newer values returned by the backend", async () => {
  const initial = { game: 0, profile: 0, external: 0 };
  const first = deferred<typeof initial>();
  const second = deferred<typeof initial>();
  const secondStarted = deferred<void>();
  const submitted: ConfigPatch[][] = [];
  const saver = createSaver(initial, (changes) => {
    submitted.push(JSON.parse(JSON.stringify(changes)));
    if (submitted.length === 1) return first.promise;
    if (submitted.length === 2) {
      secondStarted.resolve();
      return second.promise;
    }
    return Promise.resolve(applyConfigChanges({ game: 1, profile: 1, external: 2 }, changes));
  });
  saver.edit((value) => ({ ...value, game: 1 }));
  const firstFlush = saver.flush();
  saver.edit((value) => ({ ...value, profile: 1 }));
  const secondFlush = saver.flush();
  first.resolve({ game: 1, profile: 0, external: 1 });
  await secondStarted.promise;
  assert.equal(saver.displayed().external, 1);
  saver.edit((value) => ({ ...value, game: 2 }));
  const thirdFlush = saver.flush();
  second.resolve({ game: 1, profile: 1, external: 2 });
  await Promise.all([firstFlush, secondFlush, thirdFlush]);
  assert.deepEqual(submitted, [
    [{ path: ["game"], value: 1 }],
    [{ path: ["profile"], value: 1 }],
    [{ path: ["game"], value: 2 }],
  ]);
  assert.deepEqual(saver.displayed(), { game: 2, profile: 1, external: 2 });
});

test("a queued reversion survives an in-flight save for a different field", async () => {
  const initial = { cpu: 0, gpu: 0 };
  const first = deferred<typeof initial>();
  const second = deferred<typeof initial>();
  const secondStarted = deferred<void>();
  const submitted: ConfigPatch[][] = [];
  const saver = createSaver(initial, (changes) => {
    submitted.push(JSON.parse(JSON.stringify(changes)));
    if (submitted.length === 1) return first.promise;
    if (submitted.length === 2) {
      secondStarted.resolve();
      return second.promise;
    }
    return Promise.resolve(applyConfigChanges({ cpu: 1, gpu: 5 }, changes));
  });
  saver.edit((value) => ({ ...value, cpu: 1 }));
  const firstFlush = saver.flush();
  saver.edit((value) => ({ ...value, gpu: 5 }));
  const secondFlush = saver.flush();
  saver.edit((value) => ({ ...value, gpu: 0 }));
  const thirdFlush = saver.flush();
  first.resolve({ cpu: 1, gpu: 0 });
  await secondStarted.promise;
  second.resolve({ cpu: 1, gpu: 5 });
  await Promise.all([firstFlush, secondFlush, thirdFlush]);
  assert.deepEqual(submitted, [
    [{ path: ["cpu"], value: 1 }],
    [{ path: ["gpu"], value: 5 }],
    [{ path: ["gpu"], value: 0 }],
  ]);
  assert.deepEqual(saver.displayed(), { cpu: 1, gpu: 0 });
});
