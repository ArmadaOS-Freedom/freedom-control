import { toaster } from "@decky/api";
import { Field, PanelSection } from "@decky/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  getAboutConfig, getDeviceConfig, getExperimentalConfig, getInitialConfig,
  getProfilesConfig, patchTweaks, reapplyPerf, savePowerChanges,
} from "./backend";
import { RgbLighting } from "./components/RgbLighting";
import { TabNavigation } from "./components/TabNavigation";
import { ButtonRow } from "./components/widgets";
import { useBackendState } from "./hooks/useBackendState";
import type { BackendState } from "./hooks/useBackendState";
import { useConfigState, useDebouncedSave } from "./hooks/useDebouncedSave";
import { useLocale } from "./hooks/useLocale";
import { t } from "./i18n";
import { tabIcons } from "./icons";
import { waitForPendingSaves } from "./lib/configSaveQueue";
import { onGameSettingsRequest } from "./lib/gameSettingsShortcut";
import { currentGame } from "./lib/games";
import { saveTweaksWithLivePerformance } from "./lib/livePerformanceAutosave";
import { installedGames } from "./lib/steamLibrary";
import { styles } from "./styles";
import { Compatibility } from "./tabs/Compatibility";
import { Fans } from "./tabs/Fans";
import { Power } from "./tabs/Power";
import { Settings } from "./tabs/Settings";
import { TfLibraryContent } from "./tf/TfLibraryContent";
import type { Locale as TfLocale } from "./tf/i18n";
import { tfText } from "./tf/tf_i18n";
import { TouchContent } from "./touch/TouchContent";
import type { Language as TouchLanguage } from "./touch/i18n";
import type { Config, GameRef, PanelConfig, Tweaks } from "./types";

const readStartup = async () => {
  await waitForPendingSaves();
  return getInitialConfig();
};
const readSettings = async () => {
  const [settings, device, about] = await Promise.all([getExperimentalConfig(), getDeviceConfig(), getAboutConfig()]);
  return { ...settings, ...device, ...about };
};
const sectionReadOptions = { observeWindow: false };

function hasLoadedProfiles(config: PanelConfig | null): config is PanelConfig & Pick<Config, "power" | "powerDefaults"> {
  return config?.power !== undefined && config.powerDefaults !== undefined;
}

function PanelStatus({ state }: { state: Pick<BackendState<unknown>, "error" | "refresh"> }) {
  return (
    <PanelSection>
      <Field label={state.error ? t("common.loadError") : t("common.loading")} description={state.error || undefined} />
      {state.error && <ButtonRow layout="below" onClick={() => { void state.refresh(); }}>{t("common.retry")}</ButtonRow>}
    </PanelSection>
  );
}

export function Content() {
  const locale = useLocale();
  const tfLocale: TfLocale = locale === "zh-CN" ? "zh" : "en";
  const touchLocale: TouchLanguage = locale === "zh-CN" ? "zh" : "en";
  const [tab, setTab] = useState("Compatibility");
  const { config, current: configRef, setConfig } = useConfigState<PanelConfig>();
  const persistedTweaks = useRef<Tweaks | undefined>(undefined);
  const [gameBack, setGameBack] = useState<(() => void) | null>(null);
  const onGameBackChange = useCallback((handler: (() => void) | null) => setGameBack(() => handler), []);
  const [requestedGame, setRequestedGame] = useState<GameRef | null>(null);
  const consumeRequestedGame = useCallback(() => setRequestedGame(null), []);
  useEffect(() => onGameSettingsRequest((game) => {
    setTab("Compatibility");
    setRequestedGame(game);
  }), []);
  const root = useRef<HTMLDivElement>(null);

  const profileTab = tab === "Power" || tab === "Fans";
  const profilesReady = hasLoadedProfiles(config);
  const settingsReady = config?.sleepModes !== undefined;
  const aboutReady = config?.osVersion !== undefined;

  const startup = useBackendState(readStartup, 0, !!config, undefined, true, sectionReadOptions);
  const power = useBackendState(getProfilesConfig, 0, !config || profilesReady || !profileTab, undefined, true, sectionReadOptions);
  const settings = useBackendState(readSettings, 0, !config || settingsReady || tab !== "Advanced", undefined, true, sectionReadOptions);
  const about = useBackendState(getAboutConfig, 0, !config || aboutReady || tab !== "About", undefined, true, sectionReadOptions);
  const library = useBackendState(installedGames, 2000, !config || tab !== "Compatibility", root, tab === "Compatibility");

  useEffect(() => {
    if (config || !startup.value) return;
    persistedTweaks.current = startup.value.tweaks;
    setConfig({ ...startup.value, game: currentGame() });
  }, [startup.value, !!config]);

  useEffect(() => {
    if (!profileTab || profilesReady || !power.value) return;
    setConfig((current) => current && { ...current, ...power.value });
  }, [profileTab, profilesReady, power.value]);

  useEffect(() => {
    if (tab !== "Advanced" || settingsReady || !settings.value) return;
    setConfig((current) => current && { ...current, ...settings.value });
  }, [tab, settingsReady, settings.value]);

  useEffect(() => {
    if (tab !== "About" || aboutReady || !about.value) return;
    setConfig((current) => current && { ...current, ...about.value });
  }, [tab, aboutReady, about.value]);

  useEffect(() => {
    if (!config) return;
    const refreshRuntime = () => {
      try {
        const game = currentGame();
        setConfig((current) => {
          if (!current || (current.game?.appid === game?.appid && current.game?.name === game?.name)) return current;
          return { ...current, game };
        });
      } catch {
        // Steam can temporarily be between game sessions.
      }
    };
    const timer = window.setInterval(refreshRuntime, 2000);
    return () => window.clearInterval(timer);
  }, [!!config]);

  const reportSaveError = (error: unknown) => toaster.toast({ title: t("common.save"), body: String(error) });
  const savePower = useDebouncedSave({
    save: async (changes) => (await savePowerChanges(changes)).power,
    applySaved: (power) => setConfig((current) => current && { ...current, power }),
    onError: reportSaveError,
  });
  const saveTweaks = useDebouncedSave({
    // Keep the disk write and the live action in one serialized autosave batch.
    save: async (changes) => {
      const tweaks = await saveTweaksWithLivePerformance({
        before: persistedTweaks.current,
        changes,
        save: async (batch) => (await patchTweaks(batch)).tweaks,
        runningAppid: () => currentGame()?.appid,
        reapply: reapplyPerf,
        onLiveError: (error) => toaster.toast({
          title: t("options.performance"),
          body: t("compatibility.applyRunningGameError", { error: String(error) }),
        }),
      });
      persistedTweaks.current = tweaks;
      return tweaks;
    },
    applySaved: (tweaks) => setConfig((current) => current && { ...current, tweaks }),
    onError: reportSaveError,
  });
  const editConfig: typeof setConfig = (update) => {
    const before = configRef.current;
    const next = typeof update === "function" ? update(before) : update;
    savePower.record(before?.power, next?.power);
    saveTweaks.record(before?.tweaks, next?.tweaks);
    setConfig(next);
  };
  const flushTweaks = saveTweaks.flush;

  // Touch heartbeats and TF conversion belong to their plugin/system service.
  // The views only poll while the panel itself is active.
  const panels: Record<string, ReactNode> = config ? {
    Compatibility: <Compatibility requestedGame={requestedGame} onGameOpened={consumeRequestedGame} config={{ ...config, installedGames: library.value ?? config.installedGames }} library={library} onBackChange={onGameBackChange} setConfig={editConfig} flushTweaks={flushTweaks} />,
    Power: profilesReady ? <Power config={config} setConfig={editConfig} /> : <PanelStatus state={power} />,
    Touch: tab === "Touch" ? <TouchContent locale={touchLocale} /> : null,
    Fans: profilesReady ? <Fans setConfig={setConfig} /> : <PanelStatus state={power} />,
    RGB: <RgbLighting />,
    TF: tab === "TF" ? <TfLibraryContent locale={tfLocale} /> : null,
    Advanced: settingsReady ? <Settings config={config} setConfig={setConfig} /> : <PanelStatus state={settings} />,
    About: aboutReady ? <PanelSection><Field label={t("settings.osVersion")} description={config.osVersion || t("common.unknown")} /></PanelSection> : <PanelStatus state={about} />,
  } : {};

  return (
    <>
      <style>{styles}</style>
      <TabNavigation
        rootRef={root}
        activeTab={tab}
        onShowTab={setTab}
        onBack={tab === "Compatibility" ? gameBack : null}
        tabs={[
          { id: "Compatibility", title: t("gameLibrary.gameTab"), icon: tabIcons.Compatibility },
          { id: "Power", title: t("navigation.profiles"), icon: tabIcons.Power },
          { id: "Touch", title: t("touch.title"), icon: tabIcons.Touch },
          ...(config?.fanSupported ? [{ id: "Fans", title: t("fans.title"), icon: tabIcons.Fans }] : []),
          ...(config?.rgbSupported ? [{ id: "RGB", title: t("navigation.rgb"), icon: tabIcons.RGB }] : []),
          { id: "TF", title: tfText(tfLocale, "tf.title"), icon: tabIcons.TF },
          { id: "Advanced", title: t("navigation.settings"), icon: tabIcons.Advanced },
          { id: "About", title: t("navigation.about"), icon: tabIcons.About },
        ].map((item) => ({ ...item, content: config ? panels[item.id] : <PanelStatus state={startup} /> }))}
      />
    </>
  );
}
