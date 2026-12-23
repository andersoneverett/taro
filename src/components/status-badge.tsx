import type { ReactNode } from "react";

export type SemanticTone =
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "neutral"
  | "primary";

export const STATUS_TONE_CLASSES: Record<SemanticTone, string> = {
  success: "border-emerald-300 bg-emerald-50 text-emerald-950",
  warning: "border-amber-300 bg-amber-50 text-amber-950",
  danger: "border-red-300 bg-red-50 text-red-950",
  info: "border-[var(--brand-border-strong)] bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
  neutral: "border-neutral-300 bg-neutral-100 text-neutral-800",
  primary: "border-[var(--brand-primary)]/40 bg-[var(--brand-surface)] text-[var(--brand-primary-hover)]",
};

interface StatusBadgeProps {
  tone: SemanticTone;
  children: ReactNode;
  className?: string;
}

export function StatusBadge({
  tone,
  children,
  className = "",
}: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_TONE_CLASSES[tone]} ${className}`.trim()}
    >
      {children}
    </span>
  );
}

interface FeedbackBannerProps {
  tone: "success" | "warning" | "danger" | "info";
  children: ReactNode;
  className?: string;
}

export function FeedbackBanner({
  tone,
  children,
  className = "",
}: FeedbackBannerProps) {
  const role = tone === "danger" || tone === "warning" ? "alert" : "status";
  return (
    <div
      role={role}
      className={`rounded-xl border px-4 py-3 text-sm font-medium ${STATUS_TONE_CLASSES[tone]} ${className}`.trim()}
    >
      {children}
    </div>
  );
}
