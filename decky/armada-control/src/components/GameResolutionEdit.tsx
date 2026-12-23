import { Focusable, TextField } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { t, translateLabel } from "../i18n";
import { customGameResolution, gameResolutionDimensions, MAX_GAME_RESOLUTION_DIMENSION, resolutionOptions } from "../lib/steamSettings";
import { ButtonRow, ControlRow, SelectEdit } from "./widgets";

const CUSTOM = "custom";
const isPreset = (value: string) => resolutionOptions.some((option) => option.data === value);

export function GameResolutionEdit({ value, onChange, disabled = false }: {
  value: string;
  onChange: (value: string) => Promise<boolean>;
  disabled?: boolean;
}) {
  const [custom, setCustom] = useState(() => !isPreset(value));
  const [dimensions, setDimensions] = useState(() => gameResolutionDimensions(value));
  const [saving, setSaving] = useState<string | null>(null);
  const pending = useRef<{ value: string; showChoice: boolean } | null>(null);
  const ownValue = useRef<string | null>(null);
  useEffect(() => {
    const reflectsWrite = value === ownValue.current;
    ownValue.current = null;
    if (reflectsWrite) return;
    setCustom(!isPreset(value));
    setDimensions(gameResolutionDimensions(value));
  }, [value]);

  const normalized = customGameResolution(...dimensions);
  const displayed = saving ?? value;
  const showCustom = saving ? !isPreset(saving) : custom;
  const save = async (choice: string) => {
    if (disabled || pending.current?.value === choice) return;
    const request = { value: choice, showChoice: true };
    pending.current = request;
    ownValue.current = choice;
    setSaving(choice);
    try {
      if (await onChange(choice)) {
        if (pending.current === request && request.showChoice) {
          setCustom(!isPreset(choice));
          if (isPreset(choice)) setDimensions(gameResolutionDimensions(choice));
        }
      } else if (pending.current === request) ownValue.current = null;
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setSaving(null);
      }
    }
  };
  const options = [
    ...resolutionOptions.map((option) => ({ ...option, label: translateLabel(option.label) })),
    { data: CUSTOM, label: !isPreset(displayed) ? `${t("common.custom")}: ${displayed.replace("x", " × ")}` : t("common.custom") },
  ];

  return <>
    <SelectEdit
      label={t("compatibility.gameResolution")}
      value={showCustom ? CUSTOM : displayed}
      options={options}
      disabled={disabled}
      onChange={(choice: string) => {
        if (disabled) return;
        if (choice === CUSTOM) {
          if (pending.current) pending.current.showChoice = false;
          setSaving(null);
          setCustom(true);
        } else void save(choice);
      }}
    />
    {showCustom && <>
      <ControlRow>
        <div className="armada-custom-resolution">
          <div>{t("common.custom")}:</div>
          <Focusable flow-children="row" className="armada-resolution-dimensions">
            <div><TextField
              label={t("compatibility.resolutionWidth")}
              value={dimensions[0]} inputMode="numeric" disabled={disabled}
              onChange={(event) => setDimensions([event.target.value, dimensions[1]])}
            /></div>
            <span aria-hidden="true">×</span>
            <div><TextField
              label={t("compatibility.resolutionHeight")}
              value={dimensions[1]} inputMode="numeric" disabled={disabled}
              onChange={(event) => setDimensions([dimensions[0], event.target.value])}
            /></div>
          </Focusable>
        </div>
      </ControlRow>
      <div className="armada-compat-note" role={normalized ? undefined : "status"}>
        {t("compatibility.resolutionDimensionsHint", { max: MAX_GAME_RESOLUTION_DIMENSION })}
      </div>
      <ButtonRow layout="below" disabled={disabled || !normalized || normalized === displayed} onClick={() => {
        if (normalized && normalized !== displayed) void save(normalized);
      }}>
        {saving && normalized === saving ? t("common.applying") : t("common.save")}
      </ButtonRow>
    </>}
  </>;
}
