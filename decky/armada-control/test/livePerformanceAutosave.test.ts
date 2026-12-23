import assert from "node:assert/strict";
import test from "node:test";
import { applyConfigChanges } from "../src/lib/configPatch.ts";
import type { ConfigPatch } from "../src/lib/configPatch.ts";
import { queueConfigSave } from "../src/lib/configSaveQueue.ts";
import { saveTweaksWithLivePerformance } from "../src/lib/livePerformanceAutosave.ts";
import type { Tweaks } from "../src/types.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(initial: Tweaks = { global: {}, games: {} }) {
  let disk = initial;
  let persisted = initial;
  let appid: string | undefined = "7";
  const errors: unknown[] = [];
  const steps: string[] = [];
  let beforeWrite = async () => {};
  let beforeApply = async () => {};
  const flush = (...changes: ConfigPatch[]) => queueConfigSave(async () => {
    persisted = await saveTweaksWithLivePerformance({
      before: persisted,
      changes,
      save: async (batch) => {
        steps.push("writing");
        await beforeWrite();
        disk = applyConfigChanges(disk, batch);
        steps.push("saved");
        return disk;
      },
      runningAppid: () => appid,
      reapply: async () => { steps.push("applying"); await beforeApply(); steps.push("applied"); },
      onLiveError: (error) => errors.push(error),
    });
    return persisted;
  });
  return {
    flush, steps, errors,
    disk: () => disk,
    running: (id?: string) => { appid = id; },
    beforeWrite: (fn: () => Promise<void>) => { beforeWrite = fn; },
    beforeApply: (fn: () => Promise<void>) => { beforeApply = fn; },
  };
}

const set = (value: unknown, ...path: string[]): ConfigPatch => ({ path, value });
const remove = (...path: string[]): ConfigPatch => ({ path, remove: true });

test("one merged save precedes one live reapply, and a later batch waits for both", async () => {
  const app = setup();
  const writeStarted = deferred(), finishWrite = deferred(), applyStarted = deferred(), finishApply = deferred();
  app.beforeWrite(async () => { writeStarted.resolve(); await finishWrite.promise; });
  app.beforeApply(async () => { applyStarted.resolve(); await finishApply.promise; });
  const first = app.flush(set(-3, "games", "7", "nice"), set(-8, "games", "7", "nice"),
    set("cosmos", "global", "scheduler"), set("custom", "global", "fexProfile"));
  await writeStarted.promise;
  const next = app.flush(set(-4, "games", "7", "nice"));
  assert.deepEqual(app.steps, ["writing"]);
  finishWrite.resolve();
  await applyStarted.promise;
  assert.deepEqual(app.steps, ["writing", "saved", "applying"]);
  assert.deepEqual(app.disk(), { global: { scheduler: "cosmos", fexProfile: "custom" }, games: { "7": { nice: -8 } } });
  finishApply.resolve();
  await Promise.all([first, next]);
  assert.deepEqual(app.steps, ["writing", "saved", "applying", "applied", "writing", "saved", "applying", "applied"]);
});

test("only effective live changes for the running game reapply", async () => {
  const app = setup({ global: { nice: -1, scheduler: "eevdf" }, games: { "7": { nice: -3 } } });
  await app.flush(set(-5, "global", "nice"), set(-6, "games", "8", "nice"),
    set("infinity", "global", "scheduler"),
    set(false, "games", "7", "wineTopology"), set(-4, "games", "7", "gamescopeNice"));
  await app.flush(set(-8, "games", "7", "nice"), set(-3, "games", "7", "nice"));
  await app.flush(set(-3, "games", "7", "nice"));
  assert.equal(app.steps.includes("applying"), false);
  await app.flush(remove("games", "7", "nice")); // Reset restores the global priority.
  await app.flush(set("infinity", "games", "7", "scheduler")); // Same kernel base, now explicitly set.
  await app.flush(set("cosmos", "games", "7", "scheduler"));
  await app.flush(set("all", "games", "7", "cores"));
  assert.equal(app.steps.filter((step) => step === "applied").length, 3);
  app.running();
  await app.flush(set(-9, "global", "nice"));
  assert.equal(app.steps.filter((step) => step === "applied").length, 3);
  assert.equal(app.disk().global.nice, -9);
});

test("persistence and live failures are distinct and do not block later saves", async () => {
  const app = setup();
  const offline = new Error("disk write failed");
  app.beforeWrite(async () => { throw offline; });
  await assert.rejects(app.flush(set(-2, "global", "nice")), offline);
  assert.deepEqual(app.errors, []);
  assert.deepEqual(app.steps, ["writing"]);

  app.beforeWrite(async () => {});
  const liveFailure = new Error("no running game to re-apply");
  app.beforeApply(async () => { throw liveFailure; });
  const saved = await app.flush(set(-2, "global", "nice"));
  assert.equal(saved.global.nice, -2);
  assert.deepEqual(app.errors, [liveFailure]);
  assert.equal(app.disk().global.nice, -2);
  app.beforeApply(async () => {});
  await app.flush(set(-2, "global", "nice"));
  assert.equal(app.steps.filter((step) => step === "applying").length, 1, "a no-op is not a retry");
  await app.flush(set(-4, "global", "nice"));
  assert.equal(app.steps.at(-1), "applied");
});

test("profile reset and enable changes reapply the effective running-game settings", async () => {
  const app = setup({ global: { nice: -1 }, games: { "7": { nice: -3 }, "8": { nice: -4 } } });
  await app.flush(remove("games", "8"));
  assert.equal(app.steps.includes("applying"), false);
  await app.flush(set(false, "games", "7", "enabled"));
  await app.flush(set(true, "games", "7", "enabled"));
  await app.flush(remove("games", "7"));
  assert.equal(app.steps.filter((step) => step === "applied").length, 3);
});

test("a profile save does not reapply to a different game that started while writing", async () => {
  const app = setup();
  app.beforeWrite(async () => app.running("8"));
  await app.flush(set(-4, "games", "7", "nice"));
  assert.deepEqual(app.steps, ["writing", "saved"]);
});
