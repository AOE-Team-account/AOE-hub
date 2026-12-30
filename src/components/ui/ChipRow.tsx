"use client";

import { useState } from "react";

interface ChipRowProps<T extends string> {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  /** For a question where exactly one answer is picked (onboarding Q1 and Q3):
   *  tells screen readers it is a radio group and which answer is chosen. */
  radio?: boolean;
  /** Accessible name of the radio group (the question text). */
  ariaLabel?: string;
}

export function ChipRow<T extends string>({ options, value, onChange, radio = false, ariaLabel }: ChipRowProps<T>) {
  return (
    <div className="chip-row" role={radio ? "radiogroup" : undefined} aria-label={radio ? ariaLabel : undefined}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          role={radio ? "radio" : undefined}
          aria-checked={radio ? opt.value === value : undefined}
          className={`chip${opt.value === value ? " active" : ""}`}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Like ChipRow, but several chips can be on at once. The parent decides what a click does. */
export function MultiChipRow<T extends string>({ options, values, onToggle }: { options: { value: T; label: string }[]; values: readonly T[]; onToggle: (value: T) => void }) {
  return (
    <div className="chip-row" role="group">
      {options.map((opt) => {
        const on = values.includes(opt.value);
        return (
          <button key={opt.value} type="button" className={`chip${on ? " active" : ""}`} aria-pressed={on} onClick={() => onToggle(opt.value)}>
            {on && <span aria-hidden="true">✓ </span>}
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Uncontrolled variant for cases (like onboarding chip pickers) that just
 *  need a single selected value without lifting state up. */
export function useChipRowState<T extends string>(initial: T) {
  return useState<T>(initial);
}
