import { ButtonItem, DialogButton, gamepadDialogClasses, DropdownItem, PanelSectionRow, SliderField, ToggleField } from "@decky/ui";
import type { ReactNode } from "react";
import type { ButtonItemProps, DialogButtonProps, SliderFieldProps } from "@decky/ui";
import type { DropdownChoice } from "../types";

type Option = string | DropdownChoice;

export function ControlRow({ children }: { children: ReactNode }) {
  return <PanelSectionRow>{children}</PanelSectionRow>;
}

export function ButtonRow({ children, ...props }: ButtonItemProps) {
  return <ControlRow><ButtonItem {...props}>{children}</ButtonItem></ControlRow>;
}

export function CompactButton({ className = "", ...props }: DialogButtonProps) {
  return <DialogButton {...props} className={`${gamepadDialogClasses.NoMinWidth} armada-compact-button ${className}`} />;
}

export function SelectEdit({ label, value, options, onChange, disabled, placeholder }: {
  label?: ReactNode;
  value: any;
  options: Option[];
  onChange: (data: any) => void;
  // Accepted but no longer honoured: the labelBelow branch used DropdownItemInternal,
  // which was dropped upstream to fix the Game Mode focus freeze (#272).
  labelBelow?: boolean;
  disabled?: boolean;
  placeholder?: string;
  // Accepted but no longer honoured: rows are no longer wrapped in an inset div.
  wrapperClassName?: string;
}) {
  const rgOptions = options.map((option) => (typeof option === "string" ? { data: option, label: option } : option));
  return <ControlRow>
    <DropdownItem
      label={label}
      layout="below"
      disabled={disabled}
      strDefaultLabel={placeholder}
      selectedOption={value}
      rgOptions={rgOptions}
      onChange={(option) => onChange(option.data)}
    />
  </ControlRow>;
}

export function ToggleRow({ label, value, onChange, disabled, description }: {
  label: ReactNode;
  value: any;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  description?: ReactNode;
  // Accepted but no longer honoured: rows are no longer wrapped in an inset div.
  wrapperClassName?: string;
}) {
  return <ControlRow>
    <ToggleField label={label} description={description} checked={!!value} disabled={disabled} onChange={onChange} />
  </ControlRow>;
}

export function FormattedSliderField({ label, value, showValue = true, renderValue, ...props }: SliderFieldProps & {
  renderValue?: (value: number) => string;
}) {
  return <SliderField
    {...props}
    label={showValue && renderValue ? <span className="armada-slider-label">
      <span>{label}</span>
      <span className="armada-slider-value">{renderValue(value)}</span>
    </span> : label}
    value={value}
    showValue={showValue && !renderValue}
  />;
}

export function SliderEdit({ label, description, value, min, max, step, onChange, format, disabled, renderValue, showValue = true, wrapperClassName }: {
  label: ReactNode;
  value: any;
  min: number;
  max: number;
  step: number;
  onChange: (value: any) => void;
  format?: (value: number) => any;
  description?: ReactNode;
  disabled?: boolean;
  renderValue?: (value: number) => string;
  showValue?: boolean;
  wrapperClassName?: string;
}) {
  const numeric = Number(value);
  return <ControlRow>
    <FormattedSliderField
      className={wrapperClassName}
      label={label}
      description={description}
      renderValue={renderValue}
      childrenContainerWidth="max"
      value={Number.isFinite(numeric) ? numeric : min}
      min={min}
      max={max}
      step={step}
      showValue={showValue}
      disabled={disabled}
      onChange={(next) => onChange(format ? format(next) : next)}
    />
  </ControlRow>;
}
