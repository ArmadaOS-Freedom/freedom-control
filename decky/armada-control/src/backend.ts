import { call } from "@decky/api";
import type { CompatAppliedState, Config, CurvesState, DisplayOrientationSetting, DisplayOrientationState, FanCurve, FanSettings, HomePowerState, InstalledGame, LocalUpdate, PowerConfig, RgbConfig, Tweaks, UpdateItem, UpdateProgress, UpdatesState } from "./types";

export const getConfig = () => call<[], Config>("get_config");
export const getInstalledGames = () => call<[], InstalledGame[]>("get_installed_games");
export const getCompatMappedAppids = (tool: string) => call<[string], string[]>("get_compat_mapped_appids", tool);
export const savePowerConfig = (data: PowerConfig) => call<[PowerConfig], Config>("save_power_config", data);
export const saveTweaks = (data: Tweaks) => call<[Tweaks], Config>("save_tweaks", data);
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
export const getUpdates = () => call<[], UpdatesState>("get_updates");
export const refreshUpdates = () => call<[], UpdatesState>("refresh_updates");
export const installUpdate = (id: string, releaseKey: string) => call<[string, string], UpdateItem>("install_update", id, releaseKey);
export const getUpdateProgress = (id: string) => call<[string], UpdateProgress>("get_update_progress", id);
export const getLocalUpdates = () => call<[], LocalUpdate[]>("get_local_updates");
export const deleteLocalUpdate = (kind: LocalUpdate["kind"], id: string, installedId?: string) => call<[string, string, string?], { kind: string; id: string; selectionId?: string; selectionCleared?: boolean; installedId?: string; removed: boolean }>("delete_local_update", kind, id, installedId);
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
export const getHomePower = () => call<[], HomePowerState>("get_home_power");
export const setHomePower = (enabled: boolean) => call<[boolean], HomePowerState>("set_home_power", enabled);
export const syncHomePower = () => call<[], HomePowerState>("sync_home_power");
export const restoreHomePower = () => call<[], HomePowerState>("restore_home_power");
export const getDisplayOrientation = () => call<[], DisplayOrientationState>("get_display_orientation");
// Empty string turns the override off; the backend rejects anything else.
export const setDisplayOrientation = (orientation: DisplayOrientationSetting | "") =>
  call<[string], DisplayOrientationState>("set_display_orientation", orientation);
