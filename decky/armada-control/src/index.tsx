import { definePlugin } from "@decky/api";
import { getCompatApplied, getCompatMappings, getInitialConfig, getLaunchWrapperTokens, restoreHomePower, saveCompatApplied, suspendSwipeGestures, syncHomePower } from "./backend";
import { registerGameSettingsShortcut } from "./lib/gameSettingsShortcut";
import { Content } from "./Content";
import {
  configureCompatPolicy,
  getCompatPolicyRevision,
  getProtonTools,
  handledGameAppids,
  migrateWindowsCompatTool,
  reconcileToolPins,
  registerLibraryWatcher,
} from "./lib/steamCompat";
import { registerLowPowerDownloadEntry } from "./lib/lowPowerDownloads";
import { watchPluginLaunchWrappers } from "./lib/pluginLaunchWrappers";
import { factoryDefaultTransition } from "./lib/protonPolicy";
import { installY700FrameRateChoices } from "./lib/y700FrameRateChoices";
import { registerSteamProfileLocalization } from "./lib/steamProfileLocalization";
import { installSystemInfoCpuNameFallback } from "./lib/steamSystemInfo";
import { initializeGlobalResolution } from "./lib/steamSettings";
import { registerTouchController } from "./touch/integration";

// Gamescope's edge swipes toggle the Steam menus, so a drag inside an open
// side menu (a quick access slider moved toward the edge) would close it:
// keep them off while one is open.
function watchSideMenus(): () => void {
  // Unknown until the first poll: a Steam restart with a menu open leaves the
  // gestures suspended in gamescope, so always send the state once.
  let menuOpen: boolean | null = null;
  const timer = window.setInterval(() => {
    const store = (window as any).SteamUIStore?.ActiveWindowInstance?.MenuStore;
    if (!store) return;
    const open = Number(store.m_eOpenSideMenu ?? 0) !== 0;
    if (open === menuOpen) return;
    menuOpen = open;
    suspendSwipeGestures(open).catch(() => {});
  }, 250);
  return () => {
    window.clearInterval(timer);
    if (menuOpen) suspendSwipeGestures(false).catch(() => {});
  };
}

export default definePlugin(() => {
  const unregisterGameSettingsShortcut = registerGameSettingsShortcut();
  const stopWatchingPluginWrappers = watchPluginLaunchWrappers(getLaunchWrapperTokens, (window as any).DeckyBackend);
  // Reapply the saved Steam UI preference immediately; the compatibility sweep
  // below depends on installed games and must not delay or gate this.
  syncHomePower().catch((error) => {
    console.warn("[armada-control] home power sync failed", error);
  });
  initializeGlobalResolution().catch((error) => {
    console.warn("[armada-control] global resolution init failed", error);
  });
  let unregisterLibraryWatcher = () => {};
  let disposeFrameRateChoices = () => {};
  let disposeSystemInfo = () => {};
  const unregisterProfileLocalization = registerSteamProfileLocalization();
  const unregisterLowPowerDownloads = registerLowPowerDownloadEntry();
  const stopWatchingSideMenus = watchSideMenus();
  // The touch heartbeat and its layout route live for the whole plugin
  // session, independent of which panel tab is open.
  const disposeTouchController = registerTouchController();
  const persistHandledGames = () => {
    saveCompatApplied(handledGameAppids()).catch(() => {});
  };
  let cancelled = false;
  const initialRevision = getCompatPolicyRevision();
  const services = Promise.resolve().then(() => (window as any).App?.WaitForServicesInitialized?.());
  const handledRequest = getCompatApplied()
    .then((state) => ({ state, loaded: true }))
    .catch(() => ({ state: { appids: [] as string[], protonDefault: "" }, loaded: false }));
  // The CPU name display depends only on the device class, so it installs as
  // soon as the config arrives instead of waiting on the installed-games RPC.
  const configRequest = getInitialConfig();
  configRequest
    .then(async (config) => {
      await services;
      if (cancelled) return;
      try {
        disposeSystemInfo = installSystemInfoCpuNameFallback(config.cpuDeviceClass);
        if (cancelled) {
          disposeSystemInfo();
          disposeSystemInfo = () => {};
        }
      } catch (error) {
        console.warn("[armada-control] CPU name display fallback failed to install", error);
      }
    })
    .catch(() => {});
  Promise.all([configRequest, handledRequest, services])
    .then(([config, handled]) => {
      if (cancelled) return;
      try {
        disposeFrameRateChoices = installY700FrameRateChoices(config.deviceId || "");
        if (cancelled) {
          disposeFrameRateChoices();
          disposeFrameRateChoices = () => {};
          return;
        }
      } catch (error) {
        console.warn("[armada-control] Y700 frame-rate filter failed to install", error);
      }
      const explicitTool = config.tweaks?.global?.windowsCompatTool;
      const startupUnchanged = getCompatPolicyRevision() === initialRevision;
      configureCompatPolicy(
        explicitTool,
        handled.loaded && config.tweaks?.global?.autoApplyCompat !== false,
        handled.state.appids,
        config.protonDefaults,
        config.tweaks?.games,
        startupUnchanged,
        handled.loaded,
      );
      const revision = getCompatPolicyRevision();
      let factoryDefault = handled.state.protonDefault;
      const defaults = config.protonDefaults || [];
      unregisterLibraryWatcher = registerLibraryWatcher(async (managed, active, track) => {
        const [pins, tools] = await Promise.all([getCompatMappings(), getProtonTools(true)]);
        if (!active()) return { done: false };
        const transition = factoryDefaultTransition(explicitTool,
          handled.loaded && startupUnchanged && getCompatPolicyRevision() === revision, factoryDefault, defaults, tools);
        if (transition === "wait" || !tools.length || (defaults[0] && !tools.some(({ id }) => id === defaults[0]))) {
          return { done: false, pins };
        }
        if (transition) {
          const applied = () => active() && getCompatPolicyRevision() === revision;
          const previousPins = [...managed].filter(id => pins[id] === transition.oldTool);
          const dangling = tools.some(tool => tool.id === transition.oldTool) ? [] : previousPins;
          const migrated = await migrateWindowsCompatTool(previousPins, transition.oldTool, transition.newTool, dangling, applied, track);
          if (!migrated || !applied()) return { done: false, pins };
          await saveCompatApplied(handledGameAppids(), transition.newTool);
          factoryDefault = transition.newTool;
          // Re-read persisted pins before repairing anything outside the factory transition.
          if (transition.oldTool !== transition.newTool) return { done: false, pins };
        }
        return { done: await reconcileToolPins(pins, tools, managed, active, track), pins };
      }, handled.loaded ? persistHandledGames : () => {});
    })
    .catch(() => {});
  return {
    name: "Freedom Control",
    content: <Content />,
    onDismount() {
      cancelled = true;
      // Best-effort only; backend unload owns the authoritative restore.
      restoreHomePower().catch((error) => {
        console.warn("[armada-control] home power restore failed", error);
      });
      unregisterLibraryWatcher();
      stopWatchingPluginWrappers();
      disposeFrameRateChoices();
      disposeSystemInfo();
      unregisterProfileLocalization();
      unregisterGameSettingsShortcut();
      unregisterLowPowerDownloads();
      stopWatchingSideMenus();
      disposeTouchController();
    },
    icon: (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M14 17H5" />
        <path d="M19 7h-9" />
        <circle cx="17" cy="17" r="3" />
        <circle cx="7" cy="7" r="3" />
      </svg>
    ),
    alwaysRender: true,
  };
});
