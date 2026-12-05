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
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    setCustom(!isPreset(value));
    setDimensions(gameResolutionDimensions(value));
  }, [value]);

  const normalized = customGameResolution(...dimensions);
  const locked = disabled || saving;
  const save = async (choice: string) => {
    if (disabled || pending.current) return;
    pending.current = true;
    setSaving(true);
    try {
      if (await onChange(choice)) setCustom(!isPreset(choice));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const options = [
    ...resolutionOptions.map((option) => ({ ...option, label: translateLabel(option.label) })),
    { data: CUSTOM, label: !isPreset(value) ? `${t("common.custom")}: ${value.replace("x", " × ")}` : t("common.custom") },
  ];

  return <>
    <SelectEdit
      label={t("compatibility.gameResolution")}
      value={custom ? CUSTOM : value}
      options={options}
      disabled={locked}
      onChange={(choice: string) => {
        if (locked) return;
        if (choice === CUSTOM) setCustom(true);
        else void save(choice);
      }}
    />
    {custom && <>
      <ControlRow>
        <div className="armada-custom-resolution">
          <div>{t("common.custom")}:</div>
          <Focusable flow-children="row" className="armada-resolution-dimensions">
            <div><TextField
              label={t("compatibility.resolutionWidth")}
              value={dimensions[0]} inputMode="numeric" disabled={locked}
              onChange={(event) => setDimensions([event.target.value, dimensions[1]])}
            /></div>
            <span aria-hidden="true">×</span>
            <div><TextField
              label={t("compatibility.resolutionHeight")}
              value={dimensions[1]} inputMode="numeric" disabled={locked}
              onChange={(event) => setDimensions([dimensions[0], event.target.value])}
            /></div>
          </Focusable>
        </div>
      </ControlRow>
      <div className="armada-compat-note" role={normalized ? undefined : "status"}>
        {t("compatibility.resolutionDimensionsHint", { max: MAX_GAME_RESOLUTION_DIMENSION })}
      </div>
      <ButtonRow layout="below" disabled={locked || !normalized || normalized === value} onClick={() => {
        if (!locked && normalized && normalized !== value) void save(normalized);
      }}>
        {saving ? t("common.applying") : t("common.save")}
      </ButtonRow>
    </>}
  </>;
}
