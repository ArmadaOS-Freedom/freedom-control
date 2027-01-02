import {
  DialogBody,
  DialogButton,
  DialogControlsSection,
  DialogFooter,
  Dropdown,
  Field,
  PanelSection,
  TextField,
  showModal,
} from "@decky/ui";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { getCompatMappedAppids, restartGameMode, saveCompatApplied } from "../backend";
import { ButtonRow, ControlRow, SelectEdit, SliderEdit, ToggleRow } from "../components/widgets";
import { GameMaintenanceButton } from "../components/GameMaintenance";
import { ArmadaModalRoot } from "../components/ArmadaModalRoot";
import { SteamNavigation } from "../components/SteamNavigation";
import type { NavigationHandle } from "../components/SteamNavigation";
import type { BackendState } from "../hooks/useBackendState";
import { getCurrentLocale, t, translateLabel } from "../i18n";
import { findPreset, localized, resolveEnvValues } from "../lib/envPresets";
import { getAppResolution, getGlobalResolution, initializeGlobalResolution, setAppResolution, setGlobalResolution } from "../lib/steamSettings";
import { GameResolutionEdit } from "../components/GameResolutionEdit";
import { clone } from "../lib/util";
import { normalizeSchedulerSelection } from "../lib/schedulerSelection";
import { availableGames, gameDisplayName } from "../lib/games";
import {
  FOLLOW_STEAM_COMPAT,
  USE_DEFAULT_COMPAT,
  compatSelection,
  defaultWindowsCompatTool,
  getAppCompatTools,
  getProtonTools,
  handledGameAppids,
  markCompatHandled,
  migrateWindowsCompatTool,
  resetAllGamePolicies,
  resetCompatToolToDefault,
  resetLaunchOptionsForGame,
  resolveCompatState,
  resolveProfileAppids,
  setAutoApplyCompat,
  setGameCompatChoice,
  setWindowsCompatTool,
  specifyCompatTool,
} from "../lib/steamCompat";
import type { CompatTool } from "../lib/steamCompat";
import type { PanelConfig, EnvPreset, GameRef, InstalledGame, TurnipDriver } from "../types";

const PERF_KEYS = [
  "cores", "wineTopology", "nice", "gamescopeCores",
  "gamescopeNice", "scheduler",
];

function cpulistError(text: string, cpuCount: number): string {
  const seen = new Set<number>();
  for (const part of text.split(",")) {
    const item = part.trim();
    if (!item) continue;
    const match = /^(\d+)(?:-(\d+))?$/.exec(item);
    if (!match) return t("compatibility.invalidCoreEntry", { value: item });
    const low = Number(match[1]);
    const high = match[2] !== undefined ? Number(match[2]) : low;
    if (high < low) return t("compatibility.invalidCoreRange", { value: item });
    for (let cpu = low; cpu <= high; cpu++) {
      if (cpu >= cpuCount) return t("compatibility.cpuNotFound", { value: cpu });
      if (seen.has(cpu)) return t("compatibility.duplicateCpu", { value: cpu });
      seen.add(cpu);
    }
  }
  return seen.size ? "" : t("compatibility.enterCores");
}

const fexKnobs = [
  { key: "TSOEnabled", label: "TSO Enabled" },
  { key: "X87ReducedPrecision", label: "X87 Reduced Precision" },
  { key: "Multiblock", label: "Multiblock" },
  { key: "VectorTSOEnabled", label: "Vector TSO Enabled" },
  { key: "MemcpySetTSOEnabled", label: "Memcpy Set TSO Enabled" },
  { key: "HalfBarrierTSOEnabled", label: "Half Barrier TSO Enabled" },
];
const thunkModules = [
  { module: "Vulkan", label: "Host Vulkan" },
  { module: "GL", label: "Host OpenGL" },
  { module: "drm", label: "Host DRM" },
];

function ConfirmResetAllModal({ closeModal, onConfirm }: { closeModal?: () => void; onConfirm: () => void }) {
  const confirm = () => {
    closeModal?.();
    onConfirm();
  };
  return (
    <ArmadaModalRoot onCancel={closeModal}>
      <DialogBody>
        {t("compatibility.resetAllDescription")}
      </DialogBody>
      <DialogFooter className="armada-control-dialog-footer">
        <DialogButton onClick={confirm}>{t("compatibility.resetAllGames")}</DialogButton>
        <DialogButton onClick={closeModal}>{t("common.cancel")}</DialogButton>
      </DialogFooter>
    </ArmadaModalRoot>
  );
}

function ConfirmResetGameModal({
  closeModal,
  gameName,
  onConfirm,
}: {
  closeModal?: () => void;
  gameName: string;
  onConfirm: () => void;
}) {
  const confirm = () => {
    closeModal?.();
    onConfirm();
  };
  return (
    <ArmadaModalRoot onCancel={closeModal}>
      <DialogBody>
        {t("compatibility.resetGameDescription", { game: gameName })}
      </DialogBody>
      <DialogFooter className="armada-control-dialog-footer">
        <DialogButton onClick={confirm}>{t("compatibility.resetGame")}</DialogButton>
        <DialogButton onClick={closeModal}>{t("common.cancel")}</DialogButton>
      </DialogFooter>
    </ArmadaModalRoot>
  );
}

function ConfirmGameModeRestartModal({
  closeModal,
  onRestart,
}: {
  closeModal?: () => void;
  onRestart: () => void;
}) {
  const restart = () => {
    closeModal?.();
    onRestart();
  };
  return (
    <ArmadaModalRoot onCancel={closeModal}>
      <DialogBody>
        {t("compatibility.restartGameModeDescription")}
      </DialogBody>
      <DialogFooter className="armada-control-dialog-footer">
        <DialogButton onClick={restart}>{t("compatibility.restartGameMode")}</DialogButton>
        <DialogButton onClick={closeModal}>{t("common.later")}</DialogButton>
      </DialogFooter>
    </ArmadaModalRoot>
  );
}

function EnvVarModal({
  closeModal,
  initialKey,
  initialValue,
  presets,
  fromPresets,
  known,
  onSave,
  onDelete,
}: {
  closeModal?: () => void;
  initialKey: string;
  initialValue: string;
  // The documented list, shipped as data in env-presets.json.
  presets: EnvPreset[];
  // Picker mode: the name comes from the documented list instead of a text field.
  fromPresets?: boolean;
  // Values already in effect on this profile, so picking a variable shows its current setting.
  known?: Record<string, string>;
  onSave: (key: string, value: string) => void;
  onDelete?: () => void;
}) {
  const [key, setKey] = useState(initialKey);
  const [value, setValue] = useState(initialValue);
  const [nameError, setNameError] = useState("");
  const locale = getCurrentLocale();
  const preset = findPreset(presets, key);
  const pickPreset = (name: string) => {
    setKey(name);
    // The docs list no defaults, so an unset variable starts empty.
    setValue(known?.[name] ?? "");
    setNameError("");
  };
  const save = () => {
    const name = key.trim();
    if (!name || name.includes("=") || name.includes("\0")) {
      setNameError(t("compatibility.invalidVariableName"));
      return;
    }
    onSave(name, value);
    closeModal?.();
  };
  return (
    <ArmadaModalRoot onCancel={closeModal}>
      <DialogBody>
        <DialogControlsSection>
          {fromPresets ? (
            <Field label={t("common.name")} childrenLayout="below">
              <Dropdown
                strDefaultLabel={t("compatibility.selectVariable")}
                selectedOption={key}
                rgOptions={presets.map((item) => ({ data: item.name, label: item.name }))}
                onChange={(option) => pickPreset(String(option.data))}
              />
            </Field>
          ) : (
            <TextField label={t("common.name")} value={key} onChange={(event) => setKey(event.target.value)} />
          )}
          {preset ? <Field description={localized(preset.description, locale)} /> : null}
          {nameError ? <Field description={nameError} /> : null}
          {preset?.options ? (
            <Field label={t("common.value")} childrenLayout="below">
              <Dropdown
                strDefaultLabel={t("compatibility.selectValue")}
                selectedOption={value}
                rgOptions={preset.options.map((option) => ({ data: option.data, label: localized(option.label, locale) }))}
                onChange={(option) => setValue(String(option.data))}
              />
            </Field>
          ) : (
            <TextField
              label={t("common.value")}
              description={preset?.example ? t("compatibility.exampleValue", { example: preset.example }) : undefined}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
          )}
        </DialogControlsSection>
      </DialogBody>
      <DialogFooter className="armada-control-dialog-footer">
        <DialogButton disabled={fromPresets && (!key || !value)} onClick={save}>{t("common.save")}</DialogButton>
        {onDelete ? (
          <DialogButton
            onClick={() => {
              onDelete();
              closeModal?.();
            }}
          >
            {t("common.delete")}
          </DialogButton>
        ) : null}
        <DialogButton onClick={closeModal}>{t("common.cancel")}</DialogButton>
      </DialogFooter>
    </ArmadaModalRoot>
  );
}

export function Compatibility({ config, setConfig, flushTweaks, library, onBackChange, requestedGame, onGameOpened }: {
  requestedGame: GameRef | null;
  onGameOpened: () => void;
  config: PanelConfig;
  setConfig: Dispatch<SetStateAction<PanelConfig | null>>;
  flushTweaks: () => Promise<void>;
  library: BackendState<InstalledGame[]>;
  onBackChange: (handler: (() => void) | null) => void;
}) {
  const [target, setTarget] = useState<"library" | "defaults" | GameRef>("library");
  const [query, setQuery] = useState("");
  const view = useRef<NavigationHandle>(null);
  const moveFocus = useRef(false);
  const editing = target !== "library";
  const openTarget = useCallback((next: "library" | "defaults" | GameRef) => {
    moveFocus.current = true;
    setTarget(next);
  }, []);
  useEffect(() => {
    if (requestedGame) {
      openTarget(requestedGame);
      onGameOpened();
    }
  }, [requestedGame, openTarget, onGameOpened]);
  const back = useCallback(() => openTarget("library"), [openTarget]);
  useEffect(() => {
    onBackChange(editing ? back : null);
    return () => onBackChange(null);
  }, [back, editing, onBackChange]);
  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    view.current?.TakeFocus();
  }, [editing]);
  const [resolution, setResolution] = useState("Default");
  const [loadedResolutionKey, setLoadedResolutionKey] = useState("");
  const [resolutionResetVersion, setResolutionResetVersion] = useState(0);
  const [defaultResolution, setDefaultResolution] = useState(getGlobalResolution);
  const [initializingResolution, setInitializingResolution] = useState(true);
  const [resolutionMessage, setResolutionMessage] = useState("");
  const resolutionWrites = useRef(new Map<number, { value: string }>());
  const defaultResolutionWrite = useRef<object | null>(null);
  const toolWrites = useRef(new Map<string, object>());
  const steamSettingsRevision = useRef(0);
  const resettingSteamSettings = useRef(false);
  const [resettingGame, setResettingGame] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);
  const [customSelected, setCustomSelected] = useState(false);
  const [showThunks, setShowThunks] = useState(false);
  const [showPerf, setShowPerf] = useState(false);
  const [showEnv, setShowEnv] = useState(false);
  const [showDrivers, setShowDrivers] = useState(false);
  const [customCores, setCustomCores] = useState(false);
  const [customGsCores, setCustomGsCores] = useState(false);
  const [coresDraft, setCoresDraft] = useState<string | null>(null);
  const [gsCoresDraft, setGsCoresDraft] = useState<string | null>(null);
  const [restartStatus, setRestartStatus] = useState("");
  const [switchingDefault, setSwitchingDefault] = useState(false);
  const [compatTools, setCompatTools] = useState<CompatTool[]>([]);
  const [perGameTools, setPerGameTools] = useState<CompatTool[]>([]);
  const [currentTool, setCurrentTool] = useState("");
  const [globalTool, setGlobalTool] = useState(
    String(config.tweaks?.global?.windowsCompatTool || ""),
  );
  const resolvedDefaultTool = defaultWindowsCompatTool(
    compatTools, config.protonDefaults,
  );
  // The setting is kept rather than rewritten: reinstalling the tool restores the choice.
  const globalToolMissing = !!globalTool && globalTool !== FOLLOW_STEAM_COMPAT && compatTools.length > 0
    && !compatTools.some((tool) => tool.id === globalTool);
  const activeGlobalTool = !globalTool || globalToolMissing ? resolvedDefaultTool : globalTool;
  const runtimeGame = config.game;
  const games = availableGames(config);
  if (runtimeGame?.appid && !games.some((item) => item.appid === runtimeGame.appid)) games.unshift(runtimeGame);
  const search = query.trim().toLocaleLowerCase();
  const configuredGames = games.filter((item) => item.appid === runtimeGame?.appid || Object.prototype.hasOwnProperty.call(config.tweaks.games, item.appid));
  const visibleGames = search ? games.filter((item) => gameDisplayName(item).toLocaleLowerCase().includes(search)) : configuredGames;
  const game = typeof target === "object" ? target : null;
  const selectedAppidRef = useRef("");
  const pickerDefault = game?.nonSteam ? FOLLOW_STEAM_COMPAT : activeGlobalTool;
  const pickerDefaultRef = useRef(pickerDefault);
  pickerDefaultRef.current = pickerDefault;
  selectedAppidRef.current = game?.appid || "";
  const tweaks = config.tweaks;
  const tweaksRef = useRef(tweaks);
  tweaksRef.current = tweaks;
  const apps = window.SteamClient?.Apps;
  const persistHandledGames = () => saveCompatApplied(handledGameAppids()).catch(() => {});
  // null means the pin state could not be established, which callers must not read as "none".
  const pinnedToMissingTool = async (): Promise<string[] | null | undefined> => {
    if (!compatTools.length) return null;
    if (!globalToolMissing) return undefined;
    return getCompatMappedAppids(globalTool).catch(() => null);
  };
  const resolutionKey = `${game?.appid || ""}:${resolutionResetVersion}`;
  useEffect(() => {
    let cancelled = false;
    setLoadedResolutionKey("");
    async function loadResolution() {
      if (!game?.appid) {
        setResolution("Default");
        setResolutionMessage("");
        return;
      }
      const id = Number(game.appid);
      const written = resolutionWrites.current.get(id);
      if (written) {
        setResolution(written.value);
        setResolutionMessage("");
        setLoadedResolutionKey(resolutionKey);
        return;
      }
      const revision = steamSettingsRevision.current;
      const active = () => !cancelled && revision === steamSettingsRevision.current && !resolutionWrites.current.has(id);
      try {
        const current = await getAppResolution(id);
        if (active()) {
          setResolution(current || "Default");
          setResolutionMessage("");
        }
      } catch {
        if (active()) setResolutionMessage(t("compatibility.resolutionUnavailable"));
      } finally {
        if (!cancelled) setLoadedResolutionKey(resolutionKey);
      }
    }
    void loadResolution();
    return () => {
      cancelled = true;
    };
  }, [apps, game?.appid, resolutionKey]);
  useEffect(() => {
    setCustomSelected(false);
    setCustomCores(false);
    setCustomGsCores(false);
    setCoresDraft(null);
    setGsCoresDraft(null);
    setRestartStatus("");
  }, [target]);
  useEffect(() => {
    let cancelled = false;
    getProtonTools().then((tools) => {
      if (!cancelled) setCompatTools(tools);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    setCurrentTool("");
    setPerGameTools([]);
    if (!game?.appid) return;
    let cancelled = false;
    getAppCompatTools(game.appid).then((tools) => {
      if (!cancelled) setPerGameTools(tools);
    });
    return () => { cancelled = true; };
  }, [game?.appid]);
  useEffect(() => {
    let cancelled = false;
    initializeGlobalResolution()
      .then((value) => {
        if (!cancelled) setDefaultResolution(value);
      })
      .catch((error) => {
        console.warn("[armada-control] global resolution init failed", error);
      })
      .finally(() => {
        if (!cancelled) setInitializingResolution(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const gameSettings = game?.appid ? tweaks.games[game.appid] || {} : {};
  const editingDefault = !game?.appid;
  const values = editingDefault ? tweaks.global : { ...tweaks.global, ...gameSettings };
  const patchSettings = (patch: Record<string, any>) => {
    setConfig((current) => {
      if (!current) return current;
      const next = clone(current);
      let target: Record<string, any> | undefined;
      if (editingDefault) {
        target = next.tweaks.global;
      } else if (game?.appid) {
        const existing = next.tweaks.games[game.appid] || {};
        target = next.tweaks.games[game.appid] = { ...existing, name: game.name || "" };
      }
      if (target) {
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete target[key];
          else target[key] = value;
        }
      }
      return next;
    });
  };
  const syncSteamTool = useRef<(state: Awaited<ReturnType<typeof resolveCompatState>>) => void>(() => {});
  const observedSteamTools = useRef(new Map<string, string>());
  syncSteamTool.current = (state) => {
    if (!state || !game) return;
    const settings = tweaksRef.current.games[game.appid];
    const saved = settings?.steamCompatTool;
    const actual = compatSelection(state, pickerDefaultRef.current);
    const pin = state.priority >= 250 ? state.tool : "";
    const previous = observedSteamTools.current.get(game.appid);
    observedSteamTools.current.set(game.appid, pin);
    const savedTool = saved && saved !== FOLLOW_STEAM_COMPAT && saved !== USE_DEFAULT_COMPAT;
    // A missing tool can read as the Freedom fallback or as no pin. Until we
    // know otherwise, keep the saved choice for repair when it is reinstalled.
    const preserveRepairChoice = savedTool && (actual === FOLLOW_STEAM_COMPAT || actual === USE_DEFAULT_COMPAT)
      && ![...compatTools, ...perGameTools].some((tool) => tool.id === saved);
    const selection = pin && pin === saved ? saved
      : actual === USE_DEFAULT_COMPAT && saved && saved !== USE_DEFAULT_COMPAT ? state.tool : actual;
    setCurrentTool(preserveRepairChoice ? actual : selection);
    const next = selection === USE_DEFAULT_COMPAT ? undefined : selection;
    // No initial pin on a profile that has never chosen a tool is not an edit.
    if (game.nonSteam || !settings || settings.enabled === false || preserveRepairChoice || saved === next
      || (!previous && saved === undefined && selection === FOLLOW_STEAM_COMPAT)) return;
    setGameCompatChoice(game.appid, next);
    markCompatHandled(game.appid);
    persistHandledGames();
    patchSettings({ steamCompatTool: next });
  };
  useEffect(() => {
    if (target === "library") return;
    const appid = game?.appid;
    const id = Number(appid);
    let cancelled = false;
    let readingTool = false;
    let readingResolution = false;
    let toolRefreshPending = false;
    const active = () => !cancelled && !resettingSteamSettings.current;
    const refreshTool = async () => {
      if (!appid || !active() || toolWrites.current.has(appid)) return;
      if (readingTool) { toolRefreshPending = true; return; }
      readingTool = true;
      const revision = steamSettingsRevision.current;
      try {
        const state = await resolveCompatState(appid);
        if (active() && revision === steamSettingsRevision.current && selectedAppidRef.current === appid) syncSteamTool.current(state);
      } catch {
        // Keep the last known selection when Steam can't read it.
      } finally {
        readingTool = false;
        if (toolRefreshPending) { toolRefreshPending = false; void refreshTool(); }
      }
    };
    const refreshResolution = async () => {
      if (!active()) return;
      if (!appid) {
        if (!initializingResolution && !defaultResolutionWrite.current) setDefaultResolution(getGlobalResolution());
        return;
      }
      if (readingResolution || loadedResolutionKey !== resolutionKey || resolutionWrites.current.has(id)) return;
      readingResolution = true;
      const revision = steamSettingsRevision.current;
      try {
        const value = await getAppResolution(id);
        if (active() && revision === steamSettingsRevision.current && selectedAppidRef.current === appid) setResolution(value);
      } catch {
        // Keep the last known resolution on a background refresh failure.
      } finally {
        readingResolution = false;
      }
    };
    // Steam does not expose a change event for every resolution setter.
    const refresh = () => { void refreshTool(); void refreshResolution(); };
    if (appid) void refreshTool();
    else void refreshResolution();
    const timer = window.setInterval(refresh, 5000);
    // Defer so an immediate registration callback can use the populated cache.
    const details = appid && apps?.RegisterForAppDetails?.(id, (details: unknown) => {
      if (details) void Promise.resolve().then(refreshTool);
    });
    const overview = appid && apps?.RegisterForAppOverviewChanges?.(refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (details) details.unregister?.();
      if (overview) overview.unregister?.();
    };
  }, [apps, target, game?.appid, pickerDefault, initializingResolution, loadedResolutionKey, resolutionKey]);
  const resetGame = async (appid: string) => {
    if (resettingSteamSettings.current) return;
    resettingSteamSettings.current = true;
    steamSettingsRevision.current++;
    setResettingGame(true);
    setGameCompatChoice(appid);
    setConfig((current) => {
      if (!current) return current;
      const next = clone(current);
      delete next.tweaks.games[appid];
      return next;
    });
    try {
      try {
        const tool = await resetCompatToolToDefault(appid, await pinnedToMissingTool());
        observedSteamTools.current.set(appid, tool === FOLLOW_STEAM_COMPAT ? "" : tool);
        if (selectedAppidRef.current === appid) {
          setCurrentTool(tool && tool === pickerDefaultRef.current ? USE_DEFAULT_COMPAT : tool || FOLLOW_STEAM_COMPAT);
        }
        persistHandledGames();
      } catch (error) {
      }
      await resetLaunchOptionsForGame(appid);
      if (apps?.SetAppResolutionOverride) {
        try {
          await setAppResolution(Number(appid), "Default");
          if (selectedAppidRef.current === appid) {
            setResolution("Default");
            setResolutionMessage("");
            setResolutionResetVersion((version) => version + 1);
          }
        } catch (error) {
        }
      }
    } finally {
      resettingSteamSettings.current = false;
      setResettingGame(false);
    }
  };
  const setSteamResolution = async (value: string): Promise<boolean> => {
    const appid = game?.appid;
    if (!appid || !apps?.SetAppResolutionOverride) {
      setResolutionMessage(t("compatibility.resolutionUnavailable"));
      return false;
    }
    if (resettingSteamSettings.current) return false;
    const id = Number(appid);
    const request = { value };
    steamSettingsRevision.current++;
    resolutionWrites.current.set(id, request);
    const latest = () => resolutionWrites.current.get(id) === request;
    const visible = () => latest() && selectedAppidRef.current === appid && !resettingSteamSettings.current;
    setResolutionMessage("");
    try {
      await setAppResolution(id, value);
      if (visible()) setResolution(value);
      return true;
    } catch (error) {
      const saved = await getAppResolution(id).catch(() => undefined);
      if (visible()) {
        if (saved !== undefined) setResolution(saved);
        setResolutionMessage(t("compatibility.setResolutionError"));
      }
      return false;
    } finally {
      if (latest()) {
        steamSettingsRevision.current++;
        resolutionWrites.current.delete(id);
      }
    }
  };
  const setSteamDefaultResolution = async (value: string): Promise<boolean> => {
    const request = {};
    defaultResolutionWrite.current = request;
    setResolutionMessage("");
    try {
      const applied = await setGlobalResolution(value);
      if (defaultResolutionWrite.current === request) setDefaultResolution(applied);
      return true;
    } catch (error) {
      if (defaultResolutionWrite.current === request) {
        setDefaultResolution(getGlobalResolution());
        if (!selectedAppidRef.current) setResolutionMessage(t("compatibility.setDefaultResolutionError"));
      }
      return false;
    } finally {
      if (defaultResolutionWrite.current === request) defaultResolutionWrite.current = null;
    }
  };
  const resetAllGames = async () => {
    if (resettingSteamSettings.current) return;
    resettingSteamSettings.current = true;
    steamSettingsRevision.current++;
    const selectedAppid = selectedAppidRef.current;
    setResettingAll(true);
    for (const appid of Object.keys(tweaksRef.current.games)) setGameCompatChoice(appid);
    setConfig((current) => {
      if (!current) return current;
      const next = clone(current);
      next.tweaks.games = {};
      return next;
    });
    try {
      const gameAppids = await resolveProfileAppids(games.map((installed) => installed.appid));
      const pinned = await pinnedToMissingTool();
      let nextResolution = 0;
      const resetResolution = async () => {
        while (nextResolution < gameAppids.length) {
          const appid = gameAppids[nextResolution++];
          if (!apps?.SetAppResolutionOverride) continue;
          try {
            await setAppResolution(Number(appid), "Default");
          } catch (error) {
          }
        }
      };
      await Promise.all([
        resetAllGamePolicies(gameAppids, pinned),
        Promise.all(Array.from({ length: Math.min(10, gameAppids.length) }, resetResolution)),
      ]);
      await saveCompatApplied(handledGameAppids());
      setResolution("Default");
      setResolutionResetVersion((version) => version + 1);
      if (selectedAppid && selectedAppidRef.current === selectedAppid) {
        const state = await resolveCompatState(selectedAppid);
        if (state) observedSteamTools.current.set(selectedAppid, state.priority >= 250 ? state.tool : "");
        if (selectedAppidRef.current === selectedAppid) setCurrentTool(compatSelection(state, pickerDefaultRef.current));
      }
    } catch (error) {
    } finally {
      resettingSteamSettings.current = false;
      setResettingAll(false);
    }
  };
  const confirmResetAllGames = () => {
    showModal(<ConfirmResetAllModal onConfirm={() => { void resetAllGames(); }} />);
  };
  const confirmResetGame = () => {
    if (!game?.appid || resettingGame || resettingAll) return;
    const appid = game.appid;
    showModal(
      <ConfirmResetGameModal
        gameName={game.name || t("games.thisGame")}
        onConfirm={() => { void resetGame(appid); }}
      />,
    );
  };
  const toolOptions = [
    { data: FOLLOW_STEAM_COMPAT, label: t("compatibility.followSteam") },
    ...compatTools.map((tool) => ({ data: tool.id, label: tool.label })),
  ];
  const onSelectGlobalDefault = async (choice: any) => {
    if (switchingDefault) return;
    const name = String(choice);
    const oldTool = activeGlobalTool;
    setSwitchingDefault(true);
    try {
      const pinned = await pinnedToMissingTool();
      setGlobalTool(name);
      setWindowsCompatTool(name);
      patchSettings({ windowsCompatTool: name });
      await migrateWindowsCompatTool(
        config.installedGames.filter((installed) => !installed.nonSteam).map((installed) => installed.appid),
        oldTool,
        name,
        pinned,
      );
      persistHandledGames();
    } finally {
      setSwitchingDefault(false);
    }
  };
  const selectableTools = new Map<string, CompatTool>();
  for (const tool of [...perGameTools, ...compatTools]) selectableTools.set(tool.id, tool);
  if (currentTool && currentTool !== USE_DEFAULT_COMPAT && currentTool !== FOLLOW_STEAM_COMPAT && !selectableTools.has(currentTool)) {
    selectableTools.set(currentTool, { id: currentTool, label: currentTool });
  }
  const savedTool = game && !game.nonSteam && tweaks.games[game.appid]?.enabled !== false
    ? tweaks.games[game.appid]?.steamCompatTool : undefined;
  const missingTool = savedTool && savedTool !== USE_DEFAULT_COMPAT && savedTool !== FOLLOW_STEAM_COMPAT
    && compatTools.length > 0 && !selectableTools.has(savedTool)
    && (currentTool === FOLLOW_STEAM_COMPAT || currentTool === USE_DEFAULT_COMPAT);
  const perGameToolOptions = [
    ...(game?.nonSteam ? [] : [{ data: USE_DEFAULT_COMPAT, label: t("common.useDefault") }]),
    { data: FOLLOW_STEAM_COMPAT, label: t("compatibility.followSteam") },
    ...Array.from(selectableTools.values()).map((tool) => ({ data: tool.id, label: tool.label })),
  ];
  const onSelectPerGameTool = async (choice: any) => {
    if (!game?.appid || resettingSteamSettings.current) return;
    const selection = String(choice);
    if (selection === USE_DEFAULT_COMPAT && (game.nonSteam || !activeGlobalTool)) return;
    const target = selection === USE_DEFAULT_COMPAT
      ? activeGlobalTool
      : selection === FOLLOW_STEAM_COMPAT
        ? ""
        : selection;
    const { appid, nonSteam } = game;
    const request = {};
    steamSettingsRevision.current++;
    toolWrites.current.set(appid, request);
    const latest = () => toolWrites.current.get(appid) === request;
    const visible = () => latest() && selectedAppidRef.current === appid && !resettingSteamSettings.current;
    if (!nonSteam) setGameCompatChoice(appid, selection);
    setCurrentTool(selection);
    try {
      await specifyCompatTool(appid, target);
      observedSteamTools.current.set(appid, target === FOLLOW_STEAM_COMPAT ? "" : target);
      if (visible()) setCurrentTool(selection);
      if (!nonSteam && !resettingSteamSettings.current) {
        patchSettings({ steamCompatTool: selection === USE_DEFAULT_COMPAT ? undefined : selection });
        markCompatHandled(appid);
        persistHandledGames();
      }
    } catch (error) {
      if (latest() && !resettingSteamSettings.current) {
        const state = await resolveCompatState(appid).catch(() => null);
        if (latest() && !resettingSteamSettings.current) {
          const saved = tweaksRef.current.games[appid]?.steamCompatTool;
          if (!nonSteam) setGameCompatChoice(appid, saved);
          if (visible()) setCurrentTool(state && state.priority >= 250 && state.tool === saved
            ? saved : compatSelection(state, pickerDefaultRef.current));
        }
      }
    } finally {
      if (latest()) {
        steamSettingsRevision.current++;
        toolWrites.current.delete(appid);
      }
    }
  };

  const presets = config.fexProfiles || {};
  const presetEntries = Object.entries(presets);
  const storedProfile = values.fexProfile as string | undefined;
  const storedConfig = values.fexConfig as Record<string, string> | undefined;
  const ownConfig = (editingDefault ? tweaks.global.fexConfig : gameSettings.fexConfig) as Record<string, string> | undefined;
  const hasPreset = !!(storedProfile && presets[storedProfile]);
  const isCustom = customSelected || (!hasPreset && !!storedConfig);
  const fexValue = isCustom ? "custom" : hasPreset ? storedProfile! : "default";
  const fexConfig: Record<string, string> = (isCustom ? storedConfig : presets[fexValue]?.config) || presets.default?.config || {};
  const fexOptions = [...presetEntries.map(([id, profile]) => ({ data: id, label: translateLabel(profile.label) })), { data: "custom", label: t("common.custom") }];
  const onSelectFex = (id: any) => {
    if (id === "custom") {
      setCustomSelected(true);
      patchSettings({ fexProfile: "custom", fexConfig: { ...(ownConfig || fexConfig) } });
      return;
    }
    setCustomSelected(false);
    patchSettings({ fexProfile: id });
  };
  const setKnob = (key: string, on: boolean) => patchSettings({ fexProfile: "custom", fexConfig: { ...fexConfig, [key]: on ? "1" : "0" } });
  const turnipDrivers = config.turnipDrivers || [];
  const turnipLabel = (driver: TurnipDriver) => {
    const name = driver.id === "stable" ? t("compatibility.turnipStable") : driver.label;
    return driver.version ? `${name} (${driver.version})` : name;
  };
  const turnipOptions = [
    ...(editingDefault ? [] : [{ data: "", label: t("common.useDefault") }]),
    ...turnipDrivers.map((driver) => ({ data: driver.id, label: turnipLabel(driver) })),
  ];
  const ownTurnip = editingDefault ? tweaks.global.turnipDriver : gameSettings.turnipDriver;
  const knownTurnip = (id: unknown) => turnipDrivers.some((driver) => driver.id === id);
  // A saved driver that is no longer installed launches on Stable, so show Stable.
  const turnipValue = knownTurnip(ownTurnip) ? String(ownTurnip) : editingDefault || ownTurnip ? "stable" : "";
  const effectiveTurnip = turnipValue || tweaks.global.turnipDriver;
  const usesChromaVk = effectiveTurnip === "user:chromavk" && knownTurnip(effectiveTurnip);
  const thunks: Record<string, boolean> = values.thunks || {};
  const setThunk = (module: string, on: boolean) => patchSettings({ thunks: { ...thunks, [module]: on } });

  // Performance knobs: flat keys in the same merge as the FEX settings.
  // "" in a dropdown means unset (fall back to global default / built-in).
  const perf = config.perf;
  const presetIds = ["all", ...(perf?.corePresets || []).map((option) => option.data)];
  const coreOptions = [
    { data: "", label: t("common.default") },
    ...(perf?.corePresets || [{ data: "all", label: "All Cores" }]).map((option) => ({ ...option, label: translateLabel(option.label) })),
    { data: "custom", label: t("common.custom") },
  ];
  const coresValue = String(values.cores ?? "");
  const coresIsCustom = customCores || (coresValue !== "" && !presetIds.includes(coresValue));
  const cpuCount = perf?.cpuCount || 8;
  const coresText = coresDraft ?? (presetIds.includes(coresValue) ? "" : coresValue);
  const coresError = coresIsCustom ? cpulistError(coresText, cpuCount) : "";
  const gsCoresValue = String(values.gamescopeCores ?? "");
  const gsCoresIsCustom = customGsCores || (gsCoresValue !== "" && !presetIds.includes(gsCoresValue));
  const gsCoresText = gsCoresDraft ?? (presetIds.includes(gsCoresValue) ? "" : gsCoresValue);
  const gsCoresError = gsCoresIsCustom ? cpulistError(gsCoresText, cpuCount) : "";
  const onSelectCores = (choice: any) => {
    const id = String(choice);
    if (id === "custom") {
      setCustomCores(true);
      return;
    }
    setCustomCores(false);
    setCoresDraft(null);
    patchSettings({ cores: id || undefined });
  };
  const availableSchedulers = perf?.schedulers || ["eevdf"];
  const schedulerOptions = [
    { data: "", label: t("common.default") },
    ...availableSchedulers.map((name) => ({
      data: name,
      label: name === "infinity" ? "Infinity" : name.toUpperCase(),
    })),
  ];
  const gamescopeCoreOptions = [
    { data: "", label: t("common.default") },
    ...(perf?.corePresets || [{ data: "all", label: "All Cores" }]).map((option) => ({ ...option, label: translateLabel(option.label) })),
    { data: "custom", label: t("common.custom") },
  ];
  const hasGamePerfOverrides = !editingDefault
    && PERF_KEYS.some((key) => Object.prototype.hasOwnProperty.call(gameSettings, key));
  const resetGamePerformance = () => {
    setCustomCores(false);
    setCustomGsCores(false);
    setCoresDraft(null);
    setGsCoresDraft(null);
    patchSettings(Object.fromEntries(PERF_KEYS.map((key) => [key, undefined])));
  };
  // env merges per-entry; unchecking a default var stores a null tombstone
  const ownEnv = ((editingDefault ? tweaks.global.env : gameSettings.env) || {}) as Record<string, string | null>;
  const globalEnv = ((!editingDefault && tweaks.global.env) || {}) as Record<string, string>;
  const patchOwnEnv = (mutate: (next: Record<string, string | null>) => void) => {
    const next = { ...ownEnv };
    mutate(next);
    patchSettings({ env: Object.keys(next).length ? next : undefined });
  };
  const saveEnvVar = (oldKey: string | null, key: string, value: string) => {
    patchOwnEnv((next) => {
      if (oldKey && oldKey !== key) delete next[oldKey];
      next[key] = value;
    });
  };
  const deleteEnvVar = (key: string) => {
    patchOwnEnv((next) => {
      delete next[key];
    });
  };
  const openEnvVar = (key: string | null, fromPresets = false) => {
    showModal(
      <EnvVarModal
        initialKey={key || ""}
        initialValue={key ? String(ownEnv[key] ?? "") : ""}
        presets={config.envPresets}
        // A documented variable gets its typed field however it was created.
        fromPresets={fromPresets || (!!key && !!findPreset(config.envPresets, key))}
        known={resolveEnvValues(ownEnv, globalEnv)}
        onSave={(nextKey, nextValue) => saveEnvVar(key, nextKey, nextValue)}
        onDelete={key ? () => deleteEnvVar(key) : undefined}
      />,
    );
  };
  const restartWithTweaks = async () => {
    setRestartStatus(t("compatibility.restartingGameMode"));
    try {
      await flushTweaks();
      await restartGameMode();
    } catch (error) {
      setRestartStatus(t("compatibility.restartError", { error: String(error) }));
    }
  };
  const setGamescopeVulkanRealtime = (on: boolean) => {
    setConfig((current) => {
      if (!current) return current;
      const nextTweaks = clone(current.tweaks);
      nextTweaks.global.gamescopeVulkanRealtime = on;
      return { ...current, tweaks: nextTweaks };
    });
    showModal(
      <ConfirmGameModeRestartModal
        onRestart={() => { void restartWithTweaks(); }}
      />,
    );
  };
  const perfControls = (
    <>
      <div className="armada-compat-note">{t("compatibility.livePerformanceNotice")}</div>
      <div className="armada-subheader">{t("compatibility.game")}</div>
      <SelectEdit label={t("compatibility.cpuCores")} value={coresIsCustom ? "custom" : coresValue} options={coreOptions} onChange={onSelectCores} />
      {coresIsCustom ? (
        <ControlRow>
          <TextField
            label={t("compatibility.customCoresDescription")}
            value={coresText}
            onChange={(event) => {
              // draft-local until valid: invalid text must never persist
              const text = event.target.value;
              setCoresDraft(text);
              if (!cpulistError(text, cpuCount)) patchSettings({ cores: text });
            }}
          />
        </ControlRow>
      ) : null}
      {coresError && coresText ? <div className="armada-field-note">{coresError}</div> : null}
      {coresValue ? (
        <ToggleRow
          label={t("compatibility.wineCpuTopology")}
          value={values.wineTopology !== false}
          onChange={(on) => patchSettings({ wineTopology: on })}
        />
      ) : null}
      <SliderEdit label={t("compatibility.nice")} value={values.nice ?? 0} min={-20} max={19} step={1} onChange={(v) => patchSettings({ nice: v })} />
      <div className="armada-subheader">{t("compatibility.gamescope")}</div>
      <SelectEdit
        label={t("compatibility.cpuCores")}
        value={gsCoresIsCustom ? "custom" : gsCoresValue}
        options={gamescopeCoreOptions}
        onChange={(choice) => {
          const id = String(choice);
          if (id === "custom") {
            setCustomGsCores(true);
            return;
          }
          setCustomGsCores(false);
          setGsCoresDraft(null);
          patchSettings({ gamescopeCores: id || undefined });
        }}
      />
      {gsCoresIsCustom ? (
        <ControlRow>
          <TextField
            label={t("compatibility.customCores")}
            value={gsCoresText}
            onChange={(event) => {
              const text = event.target.value;
              setGsCoresDraft(text);
              if (!cpulistError(text, cpuCount)) patchSettings({ gamescopeCores: text });
            }}
          />
        </ControlRow>
      ) : null}
      {gsCoresError && gsCoresText ? <div className="armada-field-note">{gsCoresError}</div> : null}
      <SliderEdit label={t("compatibility.nice")} value={values.gamescopeNice ?? 0} min={-20} max={19} step={1} onChange={(v) => patchSettings({ gamescopeNice: v })} />
      {editingDefault ? (
        <ToggleRow
          label={t("compatibility.vulkanRealtimeQueue")}
          value={!!tweaks.global.gamescopeVulkanRealtime}
          onChange={setGamescopeVulkanRealtime}
        />
      ) : null}
      <div className="armada-subheader">{t("settings.system")}</div>
      <SelectEdit
        label={t("compatibility.cpuScheduler")}
        value={normalizeSchedulerSelection(values.scheduler, availableSchedulers)}
        options={schedulerOptions}
        onChange={(v) => patchSettings({ scheduler: String(v) || undefined })}
      />
      {hasGamePerfOverrides ? (
        <ButtonRow layout="below" onClick={resetGamePerformance}>
          {t("compatibility.resetPerformance")}
        </ButtonRow>
      ) : null}
      {restartStatus ? <Field label={t("common.status")} description={restartStatus} /> : null}
    </>
  );
  const inheritedEnvEntries = Object.entries(globalEnv).filter(([key]) => typeof ownEnv[key] !== "string");
  const ownEnvEntries = Object.entries(ownEnv).filter(([, value]) => typeof value === "string") as [string, string][];
  const envControls = (
    <>
      {inheritedEnvEntries.length ? <div className="armada-subheader">{t("compatibility.defaultVariables")}</div> : null}
      {inheritedEnvEntries.map(([key, value]) => (
        <ToggleRow
          key={key}
          label={String(value) ? `${key}=${String(value)}` : key}
          value={ownEnv[key] !== null}
          onChange={(on) => patchOwnEnv((next) => {
            if (on) delete next[key];
            else next[key] = null;
          })}
        />
      ))}
      {inheritedEnvEntries.length ? <div className="armada-subheader">{t("compatibility.perGameVariables")}</div> : null}
      {ownEnvEntries.map(([key, value]) => (
        <ButtonRow key={key} layout="below" onClick={() => openEnvVar(key)}>
          <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>
            {value ? `${key}=${value}` : key}
          </div>
        </ButtonRow>
      ))}
      {config.envPresets.length ? (
        <ButtonRow layout="below" onClick={() => openEnvVar(null, true)}>
          {t("compatibility.addCommonVariable")}
        </ButtonRow>
      ) : null}
      <ButtonRow layout="below" onClick={() => openEnvVar(null)}>
        {t("compatibility.addCustomVariable")}
      </ButtonRow>
    </>
  );

  if (!editing) {
    return (
      <SteamNavigation navRef={view} flow-children="column" noFocusRing>
        <PanelSection title={t("gameSettings.defaults")}>
          <ButtonRow layout="below" onClick={() => openTarget("defaults")}>{t("gameSettings.editDefaults")}</ButtonRow>
        </PanelSection>
        <PanelSection title={t("gameSettings.perGame", { count: configuredGames.length })}>
          {games.length > 0 && <SelectEdit
            value=""
            placeholder={t("compatibility.editGameProfile")}
            options={games.map((item) => ({ data: item.appid, label: gameDisplayName(item) }))}
            onChange={(appid) => {
              const selected = games.find((item) => item.appid === appid);
              if (selected) openTarget(selected);
            }}
          />}
          {library.error && <>
            <Field label={t("gameLibrary.loadError")} description={library.error} />
            <ButtonRow layout="below" onClick={() => { void library.refresh(); }}>{t("common.retry")}</ButtonRow>
          </>}
          {library.loading && library.value === null && <Field label={t("common.loading")} />}
          {games.length > 0 && <ControlRow>
            <TextField label={t("gameLibrary.search")} value={query} onChange={(event) => setQuery(event.target.value)} />
          </ControlRow>}
          {visibleGames.map((item) => (
            <ButtonRow key={item.appid} layout="below" onClick={() => openTarget(item)}>
              <span className="armada-game-target-label">{gameDisplayName(item)}</span>
            </ButtonRow>
          ))}
          {library.value !== null && (search || games.length === 0) && visibleGames.length === 0 && <Field label={t("gameLibrary.noResults")} />}
        </PanelSection>
      </SteamNavigation>
    );
  }

  return (
    <SteamNavigation navRef={view} flow-children="column" noFocusRing>
      <PanelSection title={game ? undefined : t("gameSettings.defaults")}>
        {game && <ControlRow>
          <div className="armada-game-maintenance-title">
            <span className="armada-game-target-label">{gameDisplayName(game)}</span>
            <GameMaintenanceButton game={game} />
          </div>
        </ControlRow>}
        <ButtonRow layout="below" onClick={back}>{t("gameLibrary.back")}</ButtonRow>
        <div className="armada-compat-note">{t("compatibility.nextLaunchNotice")}</div>
      </PanelSection>
      <PanelSection title={t("compatibility.gameProfileSettings")}>
        {editingDefault ? (
          <>
            <SelectEdit
              label={t("compatibility.defaultProton")}
              value={globalTool || activeGlobalTool}
              options={toolOptions}
              onChange={onSelectGlobalDefault}
              disabled={switchingDefault}
              placeholder={globalToolMissing ? t("compatibility.chooseProton") : undefined}
            />
            {globalToolMissing ? (
              <div className="armada-compat-note armada-note-error">
                {t("compatibility.missingTool", { tool: globalTool })}
              </div>
            ) : null}
            {activeGlobalTool === FOLLOW_STEAM_COMPAT ? (
              <div className="armada-compat-note">{t("compatibility.followSteamDescription")}</div>
            ) : (
              <ToggleRow
                label={t("compatibility.applyToNewGames")}
                value={tweaks.global.autoApplyCompat !== false}
                onChange={(enabled) => {
                  setAutoApplyCompat(enabled);
                  patchSettings({ autoApplyCompat: enabled });
                }}
              />
            )}
            <GameResolutionEdit key="default-resolution" value={defaultResolution} onChange={setSteamDefaultResolution} disabled={initializingResolution} />
          </>
        ) : (
          <>
            <SelectEdit label={t("compatibility.tool")} value={currentTool} options={perGameToolOptions} onChange={onSelectPerGameTool} disabled={resettingGame || resettingAll} />
            {missingTool && <div className="armada-compat-note armada-note-error">{t("compatibility.missingTool", { tool: savedTool })}</div>}
            <GameResolutionEdit
              key={resolutionKey}
              value={resolution}
              onChange={setSteamResolution}
              disabled={loadedResolutionKey !== resolutionKey || resettingGame || resettingAll}
            />
          </>
        )}
        {resolutionMessage ? <Field label={t("common.status")} description={resolutionMessage} /> : null}
        <SelectEdit label={t("compatibility.fexPreset")} value={fexValue} options={fexOptions} onChange={onSelectFex} />
        {isCustom
          ? fexKnobs.map((knob) => (
              <ToggleRow key={knob.key} label={translateLabel(knob.label)} value={fexConfig[knob.key] === "1"} onChange={(value) => setKnob(knob.key, value)} />
            ))
          : null}
      </PanelSection>
      <PanelSection title={t("common.advanced")}>
        <ButtonRow layout="below" onClick={() => setShowPerf((value) => !value)}>
          {showPerf ? t("compatibility.hidePerformance") : t("options.performance")}
        </ButtonRow>
        {showPerf ? <div className="armada-advanced-group">{perfControls}</div> : null}
        <ButtonRow layout="below" onClick={() => setShowThunks((value) => !value)}>
          {showThunks ? t("compatibility.hideHostThunks") : t("compatibility.hostThunks")}
        </ButtonRow>
        {showThunks ? (
          <div className="armada-advanced-group">
            {thunkModules.map((thunk) => (
              <ToggleRow key={thunk.module} label={translateLabel(thunk.label)} value={thunks[thunk.module] !== false} onChange={(value) => setThunk(thunk.module, value)} />
            ))}
          </div>
        ) : null}
        <ButtonRow layout="below" onClick={() => setShowEnv((value) => !value)}>
          {showEnv ? t("compatibility.hideEnvironment") : t("compatibility.environment")}
        </ButtonRow>
        {showEnv ? <div className="armada-advanced-group">{envControls}</div> : null}
        {turnipDrivers.length > 1 ? (
          <ButtonRow layout="below" onClick={() => setShowDrivers((value) => !value)}>
            {showDrivers ? t("compatibility.hideDrivers") : t("compatibility.drivers")}
          </ButtonRow>
        ) : null}
        {showDrivers && turnipDrivers.length > 1 ? (
          <div className="armada-advanced-group">
            <SelectEdit label={t("compatibility.vulkanDriver")} value={turnipValue} options={turnipOptions} onChange={(id: any) => patchSettings({ turnipDriver: String(id) || undefined })} />
            {usesChromaVk || turnipValue ? (
              <div className="armada-compat-note">{t(usesChromaVk ? "compatibility.chromaVkNote" : turnipValue.startsWith("user:") ? "compatibility.turnipUserNote" : "compatibility.turnipBuiltinNote")}</div>
            ) : null}
          </div>
        ) : null}
      </PanelSection>
      {!editingDefault ? (
        <PanelSection>
          <ButtonRow layout="below" disabled={resettingGame || resettingAll} onClick={confirmResetGame}>
            {resettingGame ? t("common.resetting") : t("common.resetToDefault")}
          </ButtonRow>
        </PanelSection>
      ) : (
        <PanelSection>
          <ButtonRow layout="below" disabled={resettingAll || resettingGame} onClick={confirmResetAllGames}>
            {resettingAll ? t("common.resetting") : t("compatibility.resetAllGames")}
          </ButtonRow>
        </PanelSection>
      )}
    </SteamNavigation>
  );
}
