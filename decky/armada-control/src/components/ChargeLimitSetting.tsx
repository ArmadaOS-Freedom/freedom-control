import { toaster } from "@decky/api";
import { PanelSection } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { getChargeLimit, setChargeLimit } from "../backend";
import { t } from "../i18n";
import type { ChargeLimitState } from "../types";
import { ToggleRow } from "./widgets";

// The power tab can be reopened while a save from its previous mount is in flight.
let pendingSave: Promise<ChargeLimitState> | undefined;

export function ChargeLimitSetting() {
  const [state, setState] = useState<ChargeLimitState | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);

  const show = (next: ChargeLimitState | null) => {
    if (!mounted.current) return;
    setState(next);
  };

  useEffect(() => {
    mounted.current = true;
    const load = async () => {
      await pendingSave?.catch(() => {});
      show(await getChargeLimit());
    };
    void load().catch((error) => {
      if (mounted.current) toaster.toast({ title: t("power.chargeLimitReadError"), body: String(error) });
    });
    return () => { mounted.current = false; };
  }, []);

  if (!state) return null;

  const save = async (enabled: boolean) => {
    if (pendingSave) return;
    setSaving(true);
    pendingSave = setChargeLimit(enabled);
    try {
      show(await pendingSave);
    } catch (error) {
      toaster.toast({ title: t("power.chargeLimitWriteError"), body: String(error) });
      try {
        show(await getChargeLimit());
      } catch (refreshError) {
        console.warn("[armada-control] charge limit refresh failed", refreshError);
      }
    } finally {
      pendingSave = undefined;
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <PanelSection title={t("power.battery")}>
      <ToggleRow
        label={t("power.chargeLimit")}
        description={t("power.chargeLimitManaged")}
        value={state.enabled}
        disabled={saving}
        onChange={(enabled) => { void save(enabled); }}
      />
    </PanelSection>
  );
}
