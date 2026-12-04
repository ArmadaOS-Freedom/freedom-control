import assert from "node:assert/strict";
import test from "node:test";
import { clusterRoles, cpuProfileCap, gpuProfileLimits, indexAtMost, isOverclocked, parseCpuList } from "../src/lib/freq.ts";

const ladder = [305, 400, 441, 587, 925];

test("indexAtMost picks the largest entry at or below the value", () => {
  assert.equal(indexAtMost(ladder, 441), 2);
  assert.equal(indexAtMost(ladder, 600), 3);
  assert.equal(indexAtMost(ladder, 100), 0);
});

test("isOverclocked compares against a known stock maximum", () => {
  assert.equal(isOverclocked(650, 587), true);
  assert.equal(isOverclocked(587, 587), false);
  assert.equal(isOverclocked(925, 0), false);
});

test("clusterRoles names clusters by their top frequency", () => {
  const policy = (id: number, top: number) => ({ id, khz: [300000, top] });
  assert.deepEqual(clusterRoles([policy(0, 1804800), policy(4, 2419200), policy(7, 2649600)]), ["little", "big", "prime"]);
  assert.deepEqual(clusterRoles([policy(0, 1804800), policy(2, 2419200), policy(5, 2208000), policy(7, 2649600)]), ["little", "big2", "big1", "prime"]);
  assert.deepEqual(clusterRoles([policy(0, 3532800), policy(6, 4320000)]), ["big", "prime"]);
  assert.deepEqual(clusterRoles([policy(0, 2016000)]), ["big"]);
  assert.deepEqual(clusterRoles([policy(0, 2016000), policy(4, 2016000)]), ["big1", "big2"]);
});

test("parseCpuList expands ranges and skips junk", () => {
  assert.deepEqual(parseCpuList("0-2,5,7"), [0, 1, 2, 5, 7]);
  assert.deepEqual(parseCpuList(""), []);
  assert.deepEqual(parseCpuList("x,4-2"), []);
});

test("clusterRoles follows topology when the prime core is not the fastest cluster", () => {
  // SM8650: the X4 (cpu7) tops out below the cpu2-4 A720 cluster in scaling_available_frequencies
  const sm8650 = [
    { id: 0, cpus: "0-1", khz: [300000, 2265600] },
    { id: 2, cpus: "2-4", khz: [300000, 3148800] },
    { id: 5, cpus: "5-6", khz: [300000, 2956800] },
    { id: 7, cpus: "7", khz: [300000, 3052800] },
  ];
  assert.deepEqual(clusterRoles(sm8650), ["little", "prime", "big1", "big2"]);
  assert.deepEqual(clusterRoles(sm8650, { big: "2-7", prime: "7", little: "0-1" }), ["little", "big2", "big1", "prime"]);
  assert.deepEqual(clusterRoles([{ id: 0, cpus: "0-5", khz: [3532800] }, { id: 6, cpus: "6-7", khz: [4320000] }], { big: "0-7", prime: "6-7", little: "" }), ["big", "prime"]);
  assert.deepEqual(clusterRoles([{ id: 0, cpus: "0-3", khz: [1804800] }, { id: 4, cpus: "4-6", khz: [2419200] }, { id: 7, cpus: "7", khz: [2841600] }], { prime: "9", little: "" }), ["little", "big", "prime"]);
});

test("clusterRoles keeps clusters listed as big out of the frequency fallback", () => {
  const policies = [
    { id: 0, cpus: "0-1", khz: [2265600] },
    { id: 2, cpus: "2-4", khz: [3148800] },
    { id: 5, cpus: "5-6", khz: [2956800] },
    { id: 7, cpus: "7", khz: [3052800] },
  ];
  // only BIG set: the fastest cluster is listed as big, so no prime is guessed
  assert.deepEqual(clusterRoles(policies, { big: "2-7" }), ["little", "big3", "big1", "big2"]);
  // BIG covering every cluster blocks the little guess
  assert.deepEqual(clusterRoles([{ id: 0, cpus: "0-1", khz: [2000000] }, { id: 2, cpus: "2-5", khz: [2500000] }, { id: 6, cpus: "6-7", khz: [3000000] }], { big: "0-7", prime: "6-7" }), ["big1", "big2", "prime"]);
});

test("SM8850 frequency sliders start on the saved effective limits", () => {
  const policy = { id: 6, cpus: "6-7", khz: [1056000, 2438400, 3398400, 4320000] };
  const presets = { medium: { cpu_max_policy6: "3398400" } };
  const profile = { cpu_underclock: "medium", cpu_max: "0.60" };
  assert.equal(cpuProfileCap(profile, policy, "SM8850", presets), 2438400);
  assert.equal(cpuProfileCap({ ...profile, cpu_underclock: "custom", cpu_max_policy6: 3398400 }, policy, "SM8850", presets), 3398400);
});

test("CPU frequency display checks member IDs and keeps SM8750 preset caps", () => {
  const policy = { id: 3, cpus: "2-4", khz: [300000, 2073600, 2956800] };
  const presets = { medium: { cpu_max_policy2: "2073600" } };
  const profile = { cpu_underclock: "medium", cpu_max: "0.35" };
  assert.equal(cpuProfileCap(profile, policy, "SM8750", presets), 2073600);
  assert.equal(cpuProfileCap({ ...profile, cpu_underclock: "none" }, policy, "SM8750", presets), 2956800);
  assert.equal(cpuProfileCap(profile, policy, "other"), 300000);
});

test("GPU frequency sliders retain legacy OPP choices and select fractional MHz OPPs", () => {
  const hz = [305_000_000, 441_600_000, 587_000_000, 900_000_000];
  const profile = { gpu_min: "0.40", gpu_max: "0.70" };
  assert.deepEqual(gpuProfileLimits(profile, hz), { minMhz: 441, maxMhz: 587 });
  assert.deepEqual(gpuProfileLimits({ ...profile, gpu_min_mhz: 441, gpu_max_mhz: 441 }, hz), { minMhz: 441, maxMhz: 441 });
  assert.deepEqual(gpuProfileLimits({ ...profile, gpu_min: "0.60", gpu_max_mhz: 441 }, hz), { minMhz: 441, maxMhz: 441 });
});

test("Y700 frequency labels follow the explicit middle and prime groups", () => {
  const policies = [
    { id: 0, cpus: "0-5", khz: [3628800] },
    { id: 6, cpus: "6-7", khz: [4396800] },
  ];
  assert.deepEqual(clusterRoles(policies, { big: "0-7", middle: "0-5", prime: "6-7" }), ["middle", "prime"]);
});
