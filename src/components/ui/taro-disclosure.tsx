import type { ReactNode } from "react";

interface TaroDisclosureProps {
  title: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  summaryClassName?: string;
  contentClassName?: string;
  children: ReactNode;
}

/**
 * D2: Accessible <details>/<summary> wrapper hiding the native triangle marker
 * and rendering the matching 17px deep-plum chevron inside a subtle sage well.
 */
export function TaroDisclosure({
  title,
  defaultOpen = false,
  className = "",
  summaryClassName = "",
  contentClassName = "",
  children,
}: TaroDisclosureProps) {
  return (
    <details
      open={defaultOpen}
      className={`taro-disclosure rounded-xl border border-[var(--brand-border)] bg-white shadow-sm ${className}`}
    >
      <summary
        className={`flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm font-bold text-[var(--brand-primary-hover)] transition-colors hover:bg-[var(--brand-accent-soft)]/60 ${summaryClassName}`}
      >
        <span className="min-w-0 truncate">{title}</span>
        <span
          aria-hidden="true"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)] text-[var(--brand-primary)]"
        >
          <svg
            width="17"
            height="17"
            viewBox="0 0 20 20"
            fill="none"
            className="taro-disclosure-chevron transition-transform duration-150 motion-reduce:transition-none"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M5.5 7.75L10 12.25L14.5 7.75"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </summary>
      <div className={`px-4 pb-4 pt-1 ${contentClassName}`}>{children}</div>
    </details>
  );
}
