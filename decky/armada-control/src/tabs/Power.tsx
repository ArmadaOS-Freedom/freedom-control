import { PanelSection } from "@decky/ui";
import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { ChargeLimitSetting } from "../components/ChargeLimitSetting";
import { ExtremeThermalBoostSetting } from "../components/ExtremeThermalBoostSetting";
import { ButtonRow, SelectEdit, SliderEdit } from "../components/widgets";
import { getCurrentLocale, t, translateLabel } from "../i18n";
import type { TranslationKey } from "../i18n";
import { clusterRoles, cpuProfileCap, gpuProfileLimits, indexAtMost, isOverclocked } from "../lib/freq";
import { titleCase, update } from "../lib/util";
import type { Config, CpuPolicy, PanelConfig, PowerProfile } from "../types";

const policyKey = (policy: CpuPolicy) => `cpu_max_policy${policy.id}` as const;
const clearCpuCaps = (profile: PowerProfile) => Object.fromEntries(
  Object.keys(profile).filter((key) => /^cpu_max_policy\d+$/.test(key)).map((key) => [key, null]),
);

export function Power({ config, setConfig }: { config: PanelConfig & Pick<Config, "power" | "powerDefaults">; setConfig: Dispatch<SetStateAction<PanelConfig | null>> }) {
  const [profile, setProfile] = useState(config.power.general.default_profile || "balanced");
  const p = config.power.profiles[profile];
  const profiles = Object.entries(config.power.profiles).map(([name, entry]) => ({
    data: name,
    label: translateLabel(entry.label || titleCase(name)),
  }));
  const fanCurves = Object.entries(config.power.fan_curves).map(([name, curve]) => ({
    data: name,
    label: translateLabel(curve.label || titleCase(name)),
  }));
  if (!p) return null;

  const limits = config.freqLimits;
  const cpuPolicies = limits?.cpuPolicies ?? [];
  const cpuRoles = clusterRoles(cpuPolicies, limits?.cpuTopology).map((role) =>
    /^big\d+$/.test(role) ? t("cpu.bigN", { n: role.slice(3) }) : t(`cpu.${role}` as TranslationKey));
  const deviceClass = config.cpuDeviceClass;
  const presets = config.power.underclocks?.[deviceClass];
  const underclockOptions = ["none", ...Object.keys(presets ?? {})];
  if (cpuPolicies.length > 0) underclockOptions.push("custom");
  const underclocks = [...new Set(underclockOptions)].map((data) => ({
    data,
    label: data === "custom" ? t("common.custom") : translateLabel(titleCase(data)),
  }));
  const locale = getCurrentLocale();
  const formatMhz = new Intl.NumberFormat(locale);
  const formatPercent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const clockValue = (mhz: number, freq: number, top: number) => t("power.clockValue", {
    mhz: formatMhz.format(mhz),
    percent: formatPercent.format(top > 0 ? freq / top : 0),
  });
  const gpuMhz = limits?.gpuMhz ?? [];
  const gpuLimits = gpuProfileLimits(p, limits?.gpuHz ?? []);
  const gpuMinIndex = indexAtMost(gpuMhz, gpuLimits.minMhz);
  const gpuMaxIndex = indexAtMost(gpuMhz, gpuLimits.maxMhz);
  const gpuValue = (index: number) => clockValue(gpuMhz[index], gpuMhz[index], gpuMhz[gpuMhz.length - 1]);
  const gpuStockMaxMhz = limits?.gpuStockMaxMhz ?? 0;

  const editProfile = (edit: (current: PowerProfile) => PowerProfile) => {
    setConfig((current) => {
      const entry = current?.power?.profiles[profile];
      return current && entry ? update(current, ["power", "profiles", profile], edit(entry)) : current;
    });
  };
  const setValue = (key: keyof PowerProfile, value: string | number) => {
    editProfile((current) => ({ ...current, [key]: value }));
  };
  const snapshotCpuCaps = (current: PowerProfile) =>
    Object.fromEntries(cpuPolicies.map((policy) => [policyKey(policy), cpuProfileCap(current, policy, deviceClass, presets)]));
  const setUnderclock = (level: string) => {
    editProfile((current) => ({
      ...current,
      cpu_underclock: level,
      ...(level === "custom" ? snapshotCpuCaps(current) : clearCpuCaps(current)),
    }));
  };
  const setCpuMax = (policy: CpuPolicy, index: number) => {
    editProfile((current) => ({
      ...current,
      ...snapshotCpuCaps(current),
      cpu_underclock: "custom",
      [policyKey(policy)]: policy.khz[index],
    }));
  };
  const setGpuMax = (mhz: number) => {
    editProfile((current) => {
      const { minMhz } = gpuProfileLimits(current, limits?.gpuHz ?? []);
      return { ...current, gpu_max_mhz: mhz, ...(mhz < minMhz ? { gpu_min_mhz: mhz } : {}) };
    });
  };
  const resetProfile = () => {
    const defaults = config.powerDefaults.profiles[profile];
    if (!defaults) return;
    editProfile((current) => ({
      ...defaults,
      ...clearCpuCaps({ ...current, ...defaults }),
      gpu_max_mhz: null,
      gpu_min_mhz: null,
    }));
  };

  return (
    <>
      <ChargeLimitSetting />
      <PanelSection title={t("power.editProfile")}>
        <SelectEdit value={profile} options={profiles} onChange={setProfile} />
      </PanelSection>
      <PanelSection title={t("power.profileSettings")}>
        {config.fanSupported ? (
          <SelectEdit label={t("power.fanCurve")} value={p.fan_curve} options={fanCurves} onChange={(v) => setValue("fan_curve", v)} />
        ) : null}
        {(config.perf?.governors?.length ?? 0) > 0 ? (
          <SelectEdit
            label={t("power.cpuGovernor")}
            value={p.cpu_governor}
            options={config.perf!.governors.map((g) => ({ data: g, label: translateLabel(titleCase(g)) }))}
            onChange={(v) => setValue("cpu_governor", v)}
          />
        ) : null}
        {presets ? (
          <SelectEdit label={t("power.cpuUnderclock")} value={p.cpu_underclock || "none"} options={underclocks} onChange={setUnderclock} />
        ) : null}
        {cpuPolicies.map((policy, i) => {
          const top = policy.khz[policy.khz.length - 1];
          const index = indexAtMost(policy.khz, cpuProfileCap(p, policy, deviceClass, presets));
          return <SliderEdit
            key={policy.id}
            label={t("power.cpuCluster", { role: cpuRoles[i], cpus: policy.cpus })}
            renderValue={(position) => clockValue(policy.mhz[position], policy.khz[position], top)}
            value={index}
            min={0}
            max={policy.khz.length - 1}
            step={1}
            disabled={policy.khz.length < 2}
            onChange={(position) => setCpuMax(policy, position)}
          />;
        })}
        {gpuMhz.length > 0 && <>
          <SliderEdit
            label={t("power.gpuMin")}
            renderValue={gpuValue}
            value={gpuMinIndex}
            min={0}
            max={gpuMhz.length - 1}
            step={1}
            disabled={gpuMhz.length < 2}
            onChange={(position) => setValue("gpu_min_mhz", Math.min(gpuMhz[position], gpuMhz[gpuMaxIndex]))}
          />
          <SliderEdit
            label={t("power.gpuMax")}
            description={isOverclocked(gpuMhz[gpuMaxIndex], gpuStockMaxMhz) ? t("power.gpuOverclocked", { mhz: gpuStockMaxMhz }) : undefined}
            renderValue={gpuValue}
            value={gpuMaxIndex}
            min={0}
            max={gpuMhz.length - 1}
            step={1}
            disabled={gpuMhz.length < 2}
            onChange={(position) => setGpuMax(gpuMhz[position])}
          />
        </>}
        {config.deviceId === "lenovo-tb323fu" && <ExtremeThermalBoostSetting showToggle={profile === "extreme"} />}
        <ButtonRow layout="below" onClick={resetProfile}>{t("common.resetToDefault")}</ButtonRow>
      </PanelSection>
    </>
  );
}
