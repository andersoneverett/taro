import type { Ref, SelectHTMLAttributes } from "react";

export interface TaroSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  wrapperClassName?: string;
  compact?: boolean;
  ref?: Ref<HTMLSelectElement>;
}

/**
 * D1: Custom-styled accessible <select> with a 16–18px deep-plum chevron
 * inside a subtle sage/cream well and ellipsis truncation on long option labels.
 */
export function TaroSelect({
  className = "",
  wrapperClassName = "",
  compact = false,
  disabled,
  children,
  ref,
  ...props
}: TaroSelectProps) {
  const sizeClass = compact
    ? "min-h-[36px] py-1.5 pl-2.5 pr-10 text-xs"
    : "min-h-[42px] py-2 pl-3 pr-11 text-sm";

  return (
    <div className={`relative w-full min-w-0 ${wrapperClassName}`}>
      <select
        ref={ref}
        disabled={disabled}
        {...props}
        className={`w-full appearance-none truncate rounded-lg border border-[var(--brand-border-strong)] bg-white font-medium text-[var(--brand-ink)] transition-colors focus:border-[var(--brand-primary)] focus:outline-none disabled:cursor-not-allowed disabled:border-neutral-300 disabled:bg-neutral-100 disabled:text-neutral-500 ${sizeClass} ${className}`}
      >
        {children}
      </select>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-px right-px flex items-center justify-center rounded-r-[7px] border-l ${
          compact ? "w-8" : "w-9"
        } ${
          disabled
            ? "border-neutral-300 bg-neutral-200/70 text-neutral-500"
            : "border-[var(--brand-accent-border)] bg-[var(--brand-accent-soft)] text-[var(--brand-primary)]"
        }`}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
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
    </div>
  );
}
