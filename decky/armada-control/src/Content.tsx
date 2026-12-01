import { toaster } from "@decky/api";
import { Field, PanelSection, Tabs } from "@decky/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { getConfig, getInstalledGames, patchTweaks, savePowerChanges } from "./backend";
import { RgbLighting } from "./components/RgbLighting";
import { useConfigState, useDebouncedSave } from "./hooks/useDebouncedSave";
import { useLocale } from "./hooks/useLocale";
import { t } from "./i18n";
import { tabIcons } from "./icons";
import { waitForPendingSaves } from "./lib/configSaveQueue";
import { currentGame } from "./lib/games";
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
import type { Config } from "./types";

export function Content() {
  // The TF page was written for en/zh only; the other Controller locales keep
  // their own UI language and read the TF tab in English.
  const locale = useLocale();
  const tfLocale: TfLocale = locale === "zh-CN" ? "zh" : "en";
  const touchLocale: TouchLanguage = locale === "zh-CN" ? "zh" : "en";
  const [tab, setTab] = useState("Compatibility");
  const { config, current: configRef, setConfig } = useConfigState<Config>();
  const [message, setMessage] = useState("Loading");
  const installedGamesRequested = useRef(false);
  const load = useCallback(async () => {
    try {
      await waitForPendingSaves();
      const next = await getConfig();
      next.game = currentGame();
      next.selectedGame = next.game || null;
      setConfig((current) => ({ ...next, installedGames: current?.installedGames || next.installedGames }));
    } catch (error) {
      setMessage(String(error));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    if (!config || installedGamesRequested.current) return;
    installedGamesRequested.current = true;
    let cancelled = false;
    getInstalledGames()
      .then((installedGames) => {
        if (cancelled) return;
        setConfig((current) => (current ? { ...current, installedGames } : current));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [!!config]);
  useEffect(() => {
    if (!config) return;
    let cancelled = false;
    const refreshRuntime = async () => {
      try {
        const runtimeGame = currentGame();
        if (cancelled) return;
        setConfig((current) => {
          if (!current) return current;
          const currentApp = current.game?.appid || "";
          const nextApp = runtimeGame?.appid || "";
          const currentName = current.game?.name || "";
          const nextName = runtimeGame?.name || "";
          if (currentApp === nextApp && currentName === nextName) return current;
          return { ...current, game: runtimeGame };
        });
      } catch (error) {
      }
    };
    const timer = window.setInterval(refreshRuntime, 2000);
    refreshRuntime();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [!!config]);
  const reportSaveError = (error: unknown) => toaster.toast({ title: t("common.save"), body: String(error) });
  const savePower = useDebouncedSave({
    save: async (changes) => (await savePowerChanges(changes)).power,
    applySaved: (power) => setConfig((current) => current && { ...current, power }),
    onError: reportSaveError,
  });
  const saveTweaks = useDebouncedSave({
    save: async (changes) => (await patchTweaks(changes)).tweaks,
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
  if (!config) return <PanelSection title="Freedom Control"><Field label={message === "Loading" ? t("common.loading") : message} /></PanelSection>;
  // The body keeps its automatic height for every page; the Touch page is a
  // normal-flow column that scrolls inside the Controller's own tab panel.
  const tabContent = (content: ReactNode) => (
    <div className="armada-control-tab-content">{content}</div>
  );
  const tfTabLabel = tfText(tfLocale, "tf.title");
  const touchTabLabel = t("touch.title");
  return (
    <div className="armada-control-tabs">
      <style>{styles}</style>
      <Tabs
        activeTab={tab}
        onShowTab={setTab}
        tabs={[
          { id: "Compatibility", title: tabIcons.Compatibility, content: tabContent(<Compatibility config={config} setConfig={editConfig} flushTweaks={flushTweaks} />) },
          { id: "Power", title: tabIcons.Power, content: tabContent(<Power config={config} setConfig={editConfig} />) },
          // Mounted only while its tab is active. The heartbeat and the layout
          // route are owned by the plugin lifecycle, not by this page, so
          // switching away never stops an enabled controller.
          {
            id: "Touch",
            title: (
              <span role="img" aria-label={touchTabLabel} title={touchTabLabel}>
                {tabIcons.Touch}
              </span>
            ),
            content: tabContent(tab === "Touch" ? <TouchContent locale={touchLocale} /> : null),
          },
          ...(config.fanSupported ? [
            { id: "Fans", title: tabIcons.Fans, content: tabContent(<Fans setConfig={setConfig} />) },
          ] : []),
          ...(config.rgbSupported ? [
            { id: "RGB", title: tabIcons.RGB, content: tabContent(<RgbLighting />) },
          ] : []),
          // Mounted only while its tab is active: switching away unmounts the
          // page and stops the card probe/status poll. The systemd conversion
          // job keeps running independently and a reopen resumes its status.
          {
            id: "TF",
            title: (
              <span role="img" aria-label={tfTabLabel} title={tfTabLabel}>
                {tabIcons.TF}
              </span>
            ),
            content: tabContent(tab === "TF" ? <TfLibraryContent locale={tfLocale} /> : null),
          },
          { id: "Advanced", title: tabIcons.Advanced, content: tabContent(<Settings config={config} setConfig={setConfig} />) },
        ]}
      />
    </div>
  );
}
