import { SteamSettingWrites } from "./steamSettingWrites.ts";

const GLOBAL_RESOLUTION_KEY = "gamescope_game_resolution_global";
const STARTUP_MARKER_KEY = "armada-resolution-preset-applied";

export const resolutionOptions = [
  { data: "Default", label: "Default" },
  { data: "Native", label: "Native" },
  { data: "2560x1600", label: "2560x1600" },
  { data: "2560x1440", label: "2560x1440" },
  { data: "1920x1200", label: "1920x1200" },
  { data: "1920x1080", label: "1920x1080" },
  { data: "1600x1000", label: "1600x1000" },
  { data: "1520x952", label: "1520x952" },
  { data: "1280x800", label: "1280x800" },
  { data: "1280x720", label: "1280x720" },
  { data: "960x540", label: "960x540" },
];

export const MAX_GAME_RESOLUTION_DIMENSION = 16384;

export function customGameResolution(width: string, height: string): string | null {
  const parts = [width.trim(), height.trim()];
  if (!parts.every((part) => /^\d+$/.test(part))) return null;
  const dimensions = parts.map(Number);
  if (!dimensions.every((part) => Number.isSafeInteger(part) && part > 0 && part <= MAX_GAME_RESOLUTION_DIMENSION)) return null;
  return dimensions.join("x");
}

export function gameResolutionDimensions(value: string): [string, string] {
  const match = /^(\d+)x(\d+)$/.exec(value);
  return match ? [match[1], match[2]] : ["", ""];
}

const globalWrites = new SteamSettingWrites<object, string>();
const appWrites = new WeakMap<object, SteamSettingWrites<number, string>>();
const normalizeResolution = (raw: unknown) => (typeof raw === "string" && raw) || "Default";

export function getGlobalResolution(): string {
  const store = window.settingsStore;
  const setting = store?.GetClientSetting?.(GLOBAL_RESOLUTION_KEY);
  return (store && globalWrites.read(store, setting ? normalizeResolution(setting[0]) : undefined)) || "Default";
}

export async function setGlobalResolution(value: string): Promise<string> {
  const store = window.settingsStore;
  if (!store) throw new Error("Steam settings are unavailable");
  const applied = normalizeResolution(value);
  let setter: ((value: string) => unknown) | undefined;
  await globalWrites.write(store, applied, () => {
    const setting = store?.GetClientSetting?.(GLOBAL_RESOLUTION_KEY);
    setter = setting?.[1];
    return normalizeResolution(setting?.[0]);
  }, () => {
    if (!setter) throw new Error("Steam settings are unavailable");
    return setter(value);
  });
  return applied;
}

let inflightInit: Promise<string> | null = null;

export function initializeGlobalResolution(): Promise<string> {
  if (inflightInit) return inflightInit;
  inflightInit = (async (): Promise<string> => {
    const app = (window as any).App;
    if (app && typeof app.WaitForServicesInitialized === "function") {
      await app.WaitForServicesInitialized();
    }
    const setting = window.settingsStore?.GetClientSetting?.(GLOBAL_RESOLUTION_KEY);
    const setter = setting?.[1];
    const storage = window.localStorage;
    if (!setter || !storage || storage.getItem(STARTUP_MARKER_KEY)) {
      return getGlobalResolution();
    }
    const current = getGlobalResolution();
    if (current === "Native" || current === "Default") {
      await setGlobalResolution("1280x720");
    }
    storage.setItem(STARTUP_MARKER_KEY, "1");
    return getGlobalResolution();
  })().finally(() => {
    inflightInit = null;
  });
  return inflightInit;
}

async function readAppResolution(appid: number, apps: any): Promise<string | undefined> {
  if (typeof apps?.GetResolutionOverrideForApp === "function") {
    return normalizeResolution(await apps.GetResolutionOverrideForApp(appid));
  }
  const details = window.appDetailsStore as any;
  const requested = await details?.RequestAppDetails?.(appid);
  // Some Steam builds request a refresh without returning the app details.
  const info = typeof requested === "object" && requested ? requested : details?.GetAppDetails?.(appid);
  if (info) return normalizeResolution(info.strResolutionOverride);
}

function writesForApps(apps: object): SteamSettingWrites<number, string> {
  let writes = appWrites.get(apps);
  if (!writes) appWrites.set(apps, writes = new SteamSettingWrites());
  return writes;
}

export async function getAppResolution(appid: number): Promise<string> {
  const apps = window.SteamClient?.Apps;
  const read = () => readAppResolution(appid, apps);
  return (await (apps ? writesForApps(apps).readAsync(appid, read) : read())) || "Default";
}

export async function setAppResolution(appid: number, value: string): Promise<void> {
  const apps = window.SteamClient?.Apps;
  if (!apps?.SetAppResolutionOverride) throw new Error("Steam resolution settings are unavailable");
  await writesForApps(apps).write(appid, normalizeResolution(value), () => readAppResolution(appid, apps).catch(() => undefined),
    () => apps.SetAppResolutionOverride(appid, value));
}
