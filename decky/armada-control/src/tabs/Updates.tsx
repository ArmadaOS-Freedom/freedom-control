import { ButtonItem, DialogBody, DialogButton, DialogFooter, Field, PanelSection, PanelSectionRow, showModal } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { deleteLocalUpdate, getCompatMappedAppids, getInstalledGames, getLocalUpdates, getUpdateProgress, getUpdates, installUpdate, refreshUpdates, restartGameMode, saveCompatApplied, saveTweaks } from "../backend";
import { ArmadaModalRoot } from "../components/ArmadaModalRoot";
import { t } from "../i18n";
import { defaultWindowsCompatTool, FOLLOW_STEAM_COMPAT, getProtonTools, handledGameAppids, migrateWindowsCompatTool, setWindowsCompatTool } from "../lib/steamCompat";
import type { Config, LocalUpdate, Tweaks, UpdateItem, UpdateProgress, UpdatesState } from "../types";

function CompatRestartModal({ closeModal, name }: { closeModal?: () => void; name: string }) {
  const pending = useRef(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");
  const restart = async () => {
    if (pending.current) return;
    pending.current = true;
    setRestarting(true);
    setError("");
    try {
      await restartGameMode();
    } catch (error) {
      setError(t("compatibility.restartError", { error: String(error) }));
      pending.current = false;
      setRestarting(false);
      return;
    }
    closeModal?.();
  };
  return (
    <ArmadaModalRoot onCancel={() => { if (!pending.current) closeModal?.(); }}>
      <DialogBody>{t("updates.restartForCompatDiscovery", { name })}{error ? <Field label={error} /> : null}</DialogBody>
      <DialogFooter className="armada-control-dialog-footer">
        <DialogButton disabled={restarting} onClick={() => { void restart(); }}>{t("compatibility.restartGameMode")}</DialogButton>
        <span className="armada-control-dialog-divider" />
        <DialogButton disabled={restarting} onClick={closeModal}>{t("common.later")}</DialogButton>
      </DialogFooter>
    </ArmadaModalRoot>
  );
}

function UpdateText({ label, description }: { label: string; description?: string }) {
  return (
    <div className="armada-update-text">
      <div className="armada-update-label">{label}</div>
      {description ? <div className="armada-update-description">{description}</div> : null}
    </div>
  );
}

function updateSection(title: string, items: UpdateItem[], busy: string, progress: UpdateProgress | null, install: (item: UpdateItem) => void, empty: string) {
  return (
    <PanelSection title={title}>
      {items.length ? items.map((item) => (
        <div key={`${item.kind}:${item.id}`} className="armada-update-entry">
          <PanelSectionRow>
            <UpdateText label={`${item.label.split(" · ").slice(-1)[0]}${item.version ? ` · ${item.version}` : ""}`} description={item.description} />
          </PanelSectionRow>
          {!item.installed ? <PanelSectionRow>
            <div className="armada-update-action">
              <ButtonItem childrenContainerWidth="max" disabled={!!busy || item.installed} onClick={() => install(item)}>
                {busy === item.id ? t(`updates.phase.${progress?.phase || "checking"}`) : item.installed ? t("updates.installedLabel") : t("updates.get")}
              </ButtonItem>
            </div>
          </PanelSectionRow> : null}
          {busy === item.id ? <PanelSectionRow>
            <div className="armada-update-progress">
              <div className="armada-update-progress-track">
                <div className="armada-update-progress-fill" style={{ width: `${Math.max(2, Math.min(100, progress?.percent || 2))}%` }} />
              </div>
              <span>{t(`updates.phase.${progress?.phase || "checking"}`)} · {progress?.percent || 0}%</span>
            </div>
          </PanelSectionRow> : null}
        </div>
      )) : <Field label={empty} />}
    </PanelSection>
  );
}

export type PendingCompatMigration = {
  previous: string;
  appids: string[];
  pinned?: string[];
};

export function Updates({ config, applySavedTweaks, withSavedTweaks, refreshDriverInventory, pendingMigrations, setPendingMigrations }: {
  config: Config;
  applySavedTweaks: (tweaks: Tweaks) => void;
  withSavedTweaks: (action: (tweaks: Tweaks) => Promise<void>) => Promise<void>;
  refreshDriverInventory: () => Promise<void>;
  pendingMigrations: PendingCompatMigration[];
  setPendingMigrations: (pending: PendingCompatMigration[]) => void;
}) {
  const [state, setState] = useState<UpdatesState | null>(null);
  const [local, setLocal] = useState<LocalUpdate[]>([]);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const localActionPending = useRef(false);
  const load = async (refresh = false) => {
    try {
      const next = await (refresh ? refreshUpdates() : getUpdates());
      setState(next);
      try {
        setLocal(await getLocalUpdates());
      } catch (error) {
        setMessage(String(error));
      }
    } catch (error) {
      setMessage(String(error));
    } finally {
      setLoading(false);
    }
  };
  const check = async (refresh = false) => {
    if (localActionPending.current) return;
    setBusy(refresh ? "refresh" : "load");
    setMessage("");
    try {
      await load(refresh);
    } finally {
      setBusy("");
    }
  };
  const selectLocal = async (item: LocalUpdate) => {
    if (busy || localActionPending.current) return;
    localActionPending.current = true;
    setBusy(`select:${item.id}`);
    const field = item.kind === "turnip" ? "turnipDriver" : "windowsCompatTool";
    const selectionId = item.kind === "compatibility" ? item.selectionId || item.installedId || item.id : item.id;
    let migrationIncomplete = false;
    setMessage("");
    try {
      const tools = item.kind === "compatibility" ? await getProtonTools(true) : [];
      if (item.kind === "compatibility" && !tools.some((tool) => tool.id === selectionId)) {
        showModal(<CompatRestartModal name={item.label} />);
        return;
      }
      await withSavedTweaks(async (tweaks) => {
        const global = { ...tweaks.global, [field]: selectionId };
        if (item.kind === "turnip" && selectionId === "stable") delete global.turnipDriver;
        const compat = item.kind === "compatibility";
        if (!compat) {
          const saved = await saveTweaks({ ...tweaks, global });
          applySavedTweaks(saved.tweaks);
          return;
        }
        const batches = [...pendingMigrations];
        if (tweaks.global.windowsCompatTool !== selectionId) {
          const previous = tweaks.global.windowsCompatTool || defaultWindowsCompatTool(tools, config.protonDefaults);
          const previousMissing = previous && previous !== FOLLOW_STEAM_COMPAT && !tools.some((tool) => tool.id === previous);
          const pinned = previousMissing ? await getCompatMappedAppids(previous) : undefined;
          const pendingAppids = new Set(batches.flatMap((batch) => batch.appids));
          const games = await getInstalledGames();
          const appids = games.filter((game) => !game.nonSteam && !pendingAppids.has(game.appid)).map((game) => game.appid);
          batches.push({ previous, appids, pinned });
          const saved = await saveTweaks({ ...tweaks, global });
          applySavedTweaks(saved.tweaks);
        }
        setWindowsCompatTool(selectionId);
        const remaining: PendingCompatMigration[] = [];
        for (const batch of batches) {
          const appids = await migrateWindowsCompatTool(batch.appids, batch.previous, selectionId, batch.pinned);
          if (appids.length) remaining.push({ ...batch, appids });
        }
        migrationIncomplete = remaining.length > 0;
        setPendingMigrations(remaining);
        await saveCompatApplied(handledGameAppids()).catch(() => {});
      });
      if (item.kind === "turnip") {
        setMessage(t("updates.driverAppliesNextLaunch", { name: item.label }));
        return;
      }
      if (!migrationIncomplete) setMessage(t("updates.selected", { name: item.label }));
    } catch (error) {
      setMessage(String(error));
    } finally {
      localActionPending.current = false;
      setBusy("");
    }
  };
  const removeLocal = async (item: LocalUpdate) => {
    if (busy || localActionPending.current || !item.removable) return;
    localActionPending.current = true;
    setBusy(`delete:${item.id}`);
    setMessage("");
    try {
      await withSavedTweaks(async (tweaks) => {
        try {
          const result = await deleteLocalUpdate(item.kind, item.id, item.installedId);
          if (result.selectionCleared) {
            const global = { ...tweaks.global };
            delete global[item.kind === "turnip" ? "turnipDriver" : "windowsCompatTool"];
            if (item.kind === "compatibility") setWindowsCompatTool(undefined);
            applySavedTweaks({ ...tweaks, global });
          }
        } catch (error) {
          try {
            setLocal(await getLocalUpdates());
          } catch {
          }
          throw error;
        }
      });
      await load();
      if (item.kind === "turnip") await refreshDriverInventory();
    } catch (error) {
      setMessage(String(error));
    } finally {
      localActionPending.current = false;
      setBusy("");
    }
  };
  useEffect(() => { void check(); }, []);
  useEffect(() => {
    if (!busy || busy === "load" || busy === "refresh" || busy.startsWith("select:") || busy.startsWith("delete:")) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const next = await getUpdateProgress(busy);
        if (!cancelled) setProgress(next);
      } catch {
      }
    };
    void poll();
    const timer = window.setInterval(poll, 500);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [busy]);
  const install = async (item: UpdateItem) => {
    if (busy || localActionPending.current) return;
    localActionPending.current = true;
    setBusy(item.id);
    setProgress({ id: item.id, phase: "checking", percent: 0, downloaded: 0, total: 0 });
    setMessage("");
    try {
      const installed = await installUpdate(item.id, item.releaseKey);
      setProgress({ id: item.id, phase: "complete", percent: 100, downloaded: 0, total: 0 });
      await load();
      if (item.kind === "turnip") await refreshDriverInventory();
      setMessage(t("updates.installed", { name: item.label }));
      if (item.kind === "compatibility") {
        const tools = await getProtonTools(true);
        const installedTool = tools.some((tool) => tool.id === (installed.selectionId || item.selectionId || installed.installedId || item.id));
        if (!installedTool) {
          showModal(<CompatRestartModal name={item.label} />);
        }
      }
    } catch (error) {
      setMessage(String(error));
      setProgress(null);
    } finally {
      localActionPending.current = false;
      setBusy("");
    }
  };
  const selectedDriverId = config.tweaks.global.turnipDriver || "stable";
  const selectedCompatId = config.tweaks.global.windowsCompatTool || "";
  const selectedDriver = local.find((item) => item.kind === "turnip" && item.id === selectedDriverId);
  const selectedCompat = local.find((item) => item.kind === "compatibility" && (item.selectionId || item.installedId || item.id) === selectedCompatId);
  const failedMigrationCount = pendingMigrations.reduce((count, batch) => count + batch.appids.length, 0);
  if (!state) return (
    <PanelSection title={t("updates.title")}>
      <Field label={loading ? t("updates.loading") : t("updates.unavailable")} description={message || (loading ? "" : t("updates.checkFailed"))} />
      <PanelSectionRow>
        <ButtonItem layout="below" childrenContainerWidth="max" disabled={!!busy} onClick={() => { void check(true); }}>
          {busy === "refresh" ? t("updates.checking") : t("updates.check")}
        </ButtonItem>
      </PanelSectionRow>
    </PanelSection>
  );
  return (
    <>
      <PanelSection title={t("updates.title")}>
        <Field description={t("updates.description")} />
        <PanelSectionRow>
          <ButtonItem layout="below" childrenContainerWidth="max" disabled={!!busy} onClick={() => { void check(true); }}>
            {busy === "refresh" ? t("updates.checking") : t("updates.check")}
          </ButtonItem>
        </PanelSectionRow>
        {!state.ok ? <Field label={t("updates.unavailable")} description={state.error || t("updates.checkFailed")} /> : null}
        {message ? <Field label={t("common.status")} description={message} /> : null}
      </PanelSection>
      <PanelSection title={t("updates.currentSelection")}>
        <Field label={t("updates.currentDriver")} description={selectedDriver?.label || (selectedDriverId === "stable" ? t("updates.builtInDriver") : selectedDriverId || t("updates.noneSelected"))} />
        <Field label={t("updates.currentCompat")} description={selectedCompat?.label || selectedCompatId || t("updates.noneSelected")} />
        {failedMigrationCount > 0 && selectedCompat ? (
          <>
            <Field label={t("updates.migrationIncomplete", { count: failedMigrationCount })} />
            <PanelSectionRow>
              <ButtonItem childrenContainerWidth="max" disabled={!!busy} onClick={() => { void selectLocal(selectedCompat); }}>
                {t("updates.retryMigration")}
              </ButtonItem>
            </PanelSectionRow>
          </>
        ) : null}
      </PanelSection>
      {updateSection(t("updates.onlineCompat"), state.updates.filter((item) => item.kind === "compatibility"), busy, progress, (item) => { void install(item); }, t("updates.noUpdates"))}
      <PanelSection title={t("updates.localCompat")}>
        {local.filter((item) => item.kind === "compatibility").length ? local.filter((item) => item.kind === "compatibility").map((item) => (
          <div key={`compatibility:${item.storeId || "user"}:${item.installedId || item.id}`} className="armada-update-entry">
            <PanelSectionRow>
              <UpdateText label={item.label} description={item.version || (selectedCompatId === (item.selectionId || item.installedId || item.id) ? t("updates.preferred") : "")} />
            </PanelSectionRow>
            <PanelSectionRow>
              <div className="armada-update-actions">
                <div className="armada-update-action"><ButtonItem childrenContainerWidth="max" disabled={!!busy || selectedCompatId === (item.selectionId || item.installedId || item.id)} onClick={() => { void selectLocal(item); }}>{selectedCompatId === (item.selectionId || item.installedId || item.id) ? t("updates.preferred") : t("updates.select")}</ButtonItem></div>
                {item.removable ? <div className="armada-update-action"><ButtonItem childrenContainerWidth="max" disabled={!!busy} onClick={() => { void removeLocal(item); }}>{t("updates.remove")}</ButtonItem></div> : null}
              </div>
            </PanelSectionRow>
          </div>
        )) : <Field label={t("updates.noLocal")} />}
      </PanelSection>
      {updateSection(t("updates.onlineDrivers"), state.updates.filter((item) => item.kind === "turnip"), busy, progress, (item) => { void install(item); }, t("updates.noUpdates"))}
      <PanelSection title={t("updates.localDrivers")}>
        {local.filter((item) => item.kind === "turnip").length ? local.filter((item) => item.kind === "turnip").map((item) => {
          return (
            <div key={`turnip:${item.id}`} className="armada-update-entry">
              <PanelSectionRow>
                <UpdateText label={item.label} description={item.version || (selectedDriverId === item.id ? t("updates.preferred") : "")} />
              </PanelSectionRow>
              <PanelSectionRow>
                <div className="armada-update-actions">
                  <div className="armada-update-action"><ButtonItem childrenContainerWidth="max" disabled={!!busy || selectedDriverId === item.id} onClick={() => { void selectLocal(item); }}>{selectedDriverId === item.id ? t("updates.preferred") : t("updates.select")}</ButtonItem></div>
                  {item.removable ? <div className="armada-update-action"><ButtonItem childrenContainerWidth="max" disabled={!!busy} onClick={() => { void removeLocal(item); }}>{t("updates.remove")}</ButtonItem></div> : null}
                </div>
              </PanelSectionRow>
            </div>
          );
        }) : <Field label={t("updates.noLocal")} />}
      </PanelSection>
    </>
  );
}
