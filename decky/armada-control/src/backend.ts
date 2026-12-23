import { call } from "@decky/api";
import type { ConfigPatch } from "./lib/configPatch";
import type { CompatAppliedState, GameMaintenanceState, Config, CurvesState, DisplayOrientationSetting, DisplayOrientationState, ExtremeThermalBoostState, FanCurve, FanSettings, HomePowerState, InstalledGame, PowerConfig, PowerProfile, RgbConfig, Tweaks } from "./types";

type InitialConfig = Pick<Config, "tweaks" | "installedGames" | "fexProfiles" | "turnipDrivers" | "envPresets" | "perf" |
  "cpuDeviceClass" | "deviceId" | "rgbSupported" | "fanSupported" | "protonDefaults"> & { tweaksDefaults: Tweaks };
type ProfilesConfig = Pick<Config, "power" | "powerDefaults" | "freqLimits">;
type DeviceConfig = Pick<Config, "chargingFanPwm" | "fanSupported">;
type AboutConfig = Pick<Config, "osVersion" | "sshEnabled">;
type ExperimentalConfig = Pick<Config, "bottomScreenSupported" | "bottomScreenEnabled" |
  "bottomScreenBrightnessSupported" | "bottomScreenActive" | "bottomScreenBrightness" |
  "swipeGesturesEnabled" | "swipeGesturesInGameEnabled" | "mtpEnabled" |
  "usbNetworkEnabled" | "usbNetworkSupported" | "usbNetworkPaused" |
  "desktopMode" | "desktopModes" | "sleepMode" | "sleepModes">;

export const getConfig = () => call<[], Config>("get_config");
export const getInitialConfig = () => call<[], InitialConfig>("get_initial_config");
export const getProfilesConfig = () => call<[], ProfilesConfig>("get_profiles_config");
export const getDeviceConfig = () => call<[], DeviceConfig>("get_device_config");
export const getExperimentalConfig = () => call<[], ExperimentalConfig>("get_experimental_config");
export const getAboutConfig = () => call<[], AboutConfig>("get_about_config");
export const getInstalledGames = () => call<[], InstalledGame[]>("get_installed_games");
export const getLaunchWrapperTokens = () => call<[], string[]>("get_launch_wrapper_tokens");
export const getGameMaintenance = (appid: string) => call<[string], GameMaintenanceState>("get_game_maintenance", appid);
export const clearShaderCache = (appid: string) => call<[string], GameMaintenanceState>("clear_shader_cache", appid);
export const clearFexCache = (appid: string) => call<[string], GameMaintenanceState>("clear_fex_cache", appid);
export const deleteGamePrefix = (appid: string) => call<[string], GameMaintenanceState>("delete_game_prefix", appid);
export const getCompatMappings = () => call<[], Record<string, string>>("get_compat_mappings");
export const getCompatMappedAppids = (tool: string) => call<[string], string[]>("get_compat_mapped_appids", tool);
export const savePowerConfig = (data: PowerConfig) => call<[PowerConfig], Config>("save_power_config", data);
export const saveTweaks = (data: Tweaks) => call<[Tweaks], Config>("save_tweaks", data);
export const patchTweaks = (changes: ConfigPatch[]) => call<[ConfigPatch[]], Pick<Config, "tweaks">>("patch_tweaks", changes);
export const patchPowerConfig = (changes: ConfigPatch[]) => call<[ConfigPatch[]], Pick<Config, "power">>("patch_power_config", changes);
export const savePowerProfile = (profileId: string, fields: Partial<Omit<PowerProfile, "label">>) =>
  call<[string, Partial<Omit<PowerProfile, "label">>], ProfilesConfig>("save_power_profile", profileId, fields);

const powerProfileFields = new Set(["cpu_governor", "cpu_max", "cpu_underclock", "gpu_max", "gpu_min", "gpu_max_mhz", "gpu_min_mhz", "fan_curve"]);
export const savePowerChanges = (changes: ConfigPatch[]) =>
  patchPowerConfig(changes.filter(({ path }) =>
    (path.length === 2 && path[0] === "general" && path[1] === "default_profile") ||
    (path.length === 3 && path[0] === "profiles" && (powerProfileFields.has(path[2]) || /^cpu_max_policy\d+$/.test(path[2]))),
  ));
export const getCompatApplied = () => call<[], CompatAppliedState>("get_compat_applied");
let compatAppliedSaveChain = Promise.resolve<unknown>(undefined);
export const saveCompatApplied = (appids: string[], protonDefault: string | null = null) => {
  const snapshot = [...appids];
  const request = compatAppliedSaveChain
    .catch(() => {})
    .then(() => call<[string[], string | null], CompatAppliedState>("save_compat_applied", snapshot, protonDefault));
  compatAppliedSaveChain = request;
  return request;
};
export const setSwipeGesturesEnabled = (enabled: boolean) => call<[boolean], boolean>("set_swipe_gestures_enabled", enabled);
export const setSwipeGesturesInGameEnabled = (enabled: boolean) => call<[boolean], boolean>("set_swipe_gestures_in_game_enabled", enabled);
export const suspendSwipeGestures = (suspended: boolean) => call<[boolean], boolean>("suspend_swipe_gestures", suspended);
export const setSshEnabled = (enabled: boolean) => call<[boolean], boolean>("set_ssh_enabled", enabled);
export const setMtpEnabled = (enabled: boolean) => call<[boolean], boolean>("set_mtp_enabled", enabled);
export const setUsbNetworkEnabled = (enabled: boolean) => call<[boolean], boolean>("set_usb_network_enabled", enabled);
export const setBottomScreenEnabled = (enabled: boolean) => call<[boolean], boolean>("set_bottom_screen_enabled", enabled);
export const setBottomScreenBrightness = (brightness: number) => call<[number], number>("set_bottom_screen_brightness", brightness);
export const getBottomScreenActive = () => call<[], boolean>("get_bottom_screen_active");
export const setDesktopMode = (value: string) => call<[string], string>("set_desktop_mode", value);
export const setSleepMode = (value: string) => call<[string], string>("set_sleep_mode", value);
export const getSleepLogsEnabled = () => call<[], boolean>("get_sleep_logs_enabled");
export const setSleepLogsEnabled = (enabled: boolean) => call<[boolean], boolean>("set_sleep_logs_enabled", enabled);
export const reapplyPerf = () => call<[], { pids?: number }>("reapply_perf");
export const restartGameMode = () => call<[], boolean>("restart_game_mode");
export const getRgb = () => call<[], RgbConfig | null>("get_rgb");
export const setRgb = (
  enabled: boolean,
  linkBrightness: boolean,
  color: string,
  saturation: number,
  maxBrightness: number,
  brightness: number,
) =>
  call<[boolean, boolean, string, number, number, number], RgbConfig>(
    "set_rgb",
    enabled,
    linkBrightness,
    color,
    saturation,
    maxBrightness,
    brightness,
  );
export const setChargingFanPwm = (pwm: number) => call<[number], number>("set_charging_fan_pwm", pwm);
export const getFansState = () => call<[], CurvesState>("get_fans_state");
export const saveFanCurves = (fanCurves: Record<string, FanCurve>, fanSettings: FanSettings) =>
  call<[Record<string, FanCurve>, FanSettings], CurvesState>("save_fan_curves", fanCurves, fanSettings);
export const getCurrentTemp = () => call<[], number | null>("get_current_temp");
export const getExtremeThermalBoost = () => call<[], ExtremeThermalBoostState>("get_extreme_thermal_boost");
export const setExtremeThermalBoost = (enabled: boolean) => call<[boolean], boolean>("set_extreme_thermal_boost", enabled);
export const getHomePower = () => call<[], HomePowerState>("get_home_power");
export const setHomePower = (enabled: boolean) => call<[boolean], HomePowerState>("set_home_power", enabled);
export const syncHomePower = () => call<[], HomePowerState>("sync_home_power");
export const restoreHomePower = () => call<[], HomePowerState>("restore_home_power");
export const getDisplayOrientation = () => call<[], DisplayOrientationState>("get_display_orientation");
// Empty string turns the override off; the backend rejects anything else.
export const setDisplayOrientation = (orientation: DisplayOrientationSetting | "") =>
  call<[string], DisplayOrientationState>("set_display_orientation", orientation);
