"use client";

import { useState } from "react";

export interface InlineConfirmButtonProps {
  /** Initial trigger label before arming (e.g. "Delete Tag"). */
  label: string;
  /** Second-step confirm label naming verb + object and any external consequence. */
  confirmLabel: string;
  /** Abort button label once armed. Defaults to "Keep". */
  abortLabel?: string;
  /** Text shown while the confirmation action is running. */
  busyLabel?: string;
  /** Action invoked on the second click. */
  onConfirm: () => void | Promise<void>;
  /** Disables buttons and displays busyLabel while running. */
  busy?: boolean;
  /** Disables the initial trigger button. */
  disabled?: boolean;
  /** Tooltip / reason shown on hover (especially when disabled). */
  title?: string;
  /** Optional explicit aria-label for the initial trigger button. */
  ariaLabel?: string;
  /** Color intent for trigger and confirm buttons. Defaults to "danger". */
  variant?: "danger" | "warning" | "neutral";
  /** Button height preset: "md" guarantees >=44px touch targets. Defaults to "sm". */
  size?: "sm" | "md";
  /** Additional classes for the initial trigger button. */
  className?: string;
}

const TRIGGER_STYLES: Record<"danger" | "warning" | "neutral", string> = {
  danger:
    "border border-red-200 bg-red-50 text-red-800 hover:bg-red-100 disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-700",
  warning:
    "border border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100 disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-700",
  neutral:
    "border border-neutral-300 bg-white text-neutral-800 hover:bg-neutral-100 disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-700",
};

const CONFIRM_STYLES: Record<"danger" | "warning" | "neutral", string> = {
  danger: "bg-red-700 text-white hover:bg-red-800",
  warning: "bg-amber-700 text-white hover:bg-amber-800",
  neutral: "bg-neutral-900 text-white hover:bg-neutral-800",
};

const SIZE_STYLES: Record<"sm" | "md", string> = {
  sm: "min-h-[36px] px-3 py-1.5 text-xs",
  md: "min-h-[44px] px-4 py-2 text-xs",
};

export function InlineConfirmButton({
  label,
  confirmLabel,
  abortLabel = "Keep",
  busyLabel = "Working...",
  onConfirm,
  busy = false,
  disabled = false,
  title,
  ariaLabel,
  variant = "danger",
  size = "sm",
  className = "",
}: InlineConfirmButtonProps) {
  const [armed, setArmed] = useState(false);

  if (armed) {
    return (
      <span
        className="inline-flex flex-wrap items-center gap-1.5"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            setArmed(false);
          }
        }}
      >
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            try {
              await onConfirm();
            } finally {
              setArmed(false);
            }
          }}
          className={`inline-flex items-center justify-center rounded-lg font-semibold transition-colors disabled:opacity-50 ${SIZE_STYLES[size]} ${CONFIRM_STYLES[variant]}`}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setArmed(false)}
          className={`inline-flex items-center justify-center rounded-lg border border-neutral-300 bg-white font-medium text-neutral-800 hover:bg-neutral-100 disabled:opacity-50 ${SIZE_STYLES[size]}`}
        >
          {abortLabel}
        </button>
      </span>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled || busy}
      title={title}
      aria-label={ariaLabel}
      onClick={() => setArmed(true)}
      className={`inline-flex items-center justify-center rounded-lg font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${SIZE_STYLES[size]} ${TRIGGER_STYLES[variant]} ${className}`}
    >
      {busy ? busyLabel : label}
    </button>
  );
}
