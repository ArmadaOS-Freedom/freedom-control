import { toaster } from "@decky/api";
import { ConfirmModal, showModal } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { getExtremeThermalBoost, setExtremeThermalBoost } from "../backend";
import { useBackendState } from "../hooks/useBackendState";
import { t } from "../i18n";
import { ButtonRow, ToggleRow } from "./widgets";

export function ExtremeThermalBoostSetting({ showToggle }: { showToggle: boolean }) {
  const { value, setValue, refresh } = useBackendState(getExtremeThermalBoost, 2000);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function apply(enabled: boolean) {
    if (!mounted.current || busy.current) return;
    busy.current = true;
    setSaving(true);
    try {
      const effective = await setExtremeThermalBoost(enabled);
      setValue((previous) => previous && { ...previous, enabled: effective });
    } catch (error) {
      toaster.toast({
        title: t("power.thermalBoostApplyError"),
        body: String(error),
      });
    } finally {
      busy.current = false;
      if (mounted.current) {
        setSaving(false);
        void refresh();
      }
    }
  }

  if (value?.recoveryPending) {
    return (
      <ButtonRow
        label={t("power.thermalBoostRecoveryTitle")}
        description={t("power.thermalBoostRecoveryDescription")}
        disabled={saving}
        onClick={() => { void apply(false); }}
      >
        {t("power.thermalBoostRetryRestore")}
      </ButtonRow>
    );
  }
  if (!showToggle || !value?.available) return null;

  return (
    <ToggleRow
      label={t("power.thermalBoost")}
      description={t(value.activeExtreme ? "power.thermalBoostDescription" : "power.thermalBoostInactive")}
      value={value.enabled}
      disabled={saving || (!value.activeExtreme && !value.enabled)}
      onChange={(enabled) => {
        if (busy.current) return;
        if (!enabled) {
          void apply(false);
          return;
        }
        showModal(
          <ConfirmModal
            strTitle={t("power.thermalBoost")}
            strDescription={t("power.thermalBoostConfirm")}
            strOKButtonText={t("power.thermalBoostEnable")}
            strCancelButtonText={t("common.cancel")}
            bDestructiveWarning
            onOK={() => { void apply(true); }}
          />,
        );
      }}
    />
  );
}
