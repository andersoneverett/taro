interface TaroMarkProps {
  className?: string;
  title?: string;
}

/**
 * The one Taro product mark: the Brand Kit Space's simple clear cup of
 * purple taro bubble tea, cream pearls, and one thick sage straw.
 * No root, mascot, badge, or alternate lockup in product chrome.
 */
export function TaroMark({ className = "h-10 w-[2.15rem]", title }: TaroMarkProps) {
  return (
    <svg
      viewBox="0 0 120 140"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <path
        d="M28 44 L92 44 L84 124 Q83 134 73 134 L47 134 Q37 134 36 124 Z"
        fill="#F7F5FA"
        stroke="#5B3E8C"
        strokeWidth="7"
        strokeLinejoin="round"
      />
      <rect
        x="66"
        y="2"
        width="16"
        height="80"
        rx="8"
        transform="rotate(18 74 42)"
        fill="#2E6F5E"
      />
      <path
        d="M33 68 L87 68 L80.5 124 Q80 130.5 73 130.5 L47 130.5 Q40 130.5 39.5 124 Z"
        fill="#5B3E8C"
      />
      <circle cx="52.5" cy="102" r="6.5" fill="#F7F5FA" />
      <circle cx="67.5" cy="102" r="6.5" fill="#F7F5FA" />
      <circle cx="46" cy="119" r="7" fill="#F7F5FA" />
      <circle cx="60" cy="119" r="7" fill="#F7F5FA" />
      <circle cx="74" cy="119" r="7" fill="#F7F5FA" />
      <rect
        x="21"
        y="32"
        width="78"
        height="15"
        rx="7.5"
        fill="#F7F5FA"
        stroke="#5B3E8C"
        strokeWidth="7"
      />
    </svg>
  );
}

interface TaroLogoProps {
  className?: string;
  markClassName?: string;
  wordmarkClassName?: string;
  tone?: "dark" | "light";
  showTagline?: boolean;
}

/**
 * Cup + lowercase wordmark. Deliberately no period/full stop:
 * Everett found the detached dot distracting, so the lockup ends at "taro".
 */
export function TaroLogo({
  className = "",
  markClassName = "h-11 w-[2.36rem]",
  wordmarkClassName = "text-[1.9rem]",
  tone = "dark",
  showTagline = false,
}: TaroLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <TaroMark className={`${markClassName} shrink-0`} />
      <span className="leading-none">
        <span
          className={`font-display block font-extrabold tracking-[-0.02em] lowercase ${wordmarkClassName} ${
            tone === "light"
              ? "text-[var(--brand-canvas)]"
              : "text-[var(--brand-primary-hover)]"
          }`}
        >
          taro
        </span>
        {showTagline ? (
          <span
            className={`mt-1 block text-xs font-semibold ${
              tone === "light"
                ? "text-[var(--brand-surface)]"
                : "text-[var(--brand-muted)]"
            }`}
          >
            Fill the shift.
          </span>
        ) : null}
      </span>
    </span>
  );
}

export function PoweredByTaro({
  className = "",
  markClassName = "h-8 w-[1.72rem]",
  tone = "dark",
}: {
  className?: string;
  markClassName?: string;
  tone?: "dark" | "light";
}) {
  return (
    <span
      className={`inline-flex items-center justify-center gap-2 text-xs font-bold ${
        tone === "light"
          ? "text-[var(--brand-surface)]"
          : "text-[var(--brand-muted)]"
      } ${className}`}
    >
      <TaroMark className={`${markClassName} shrink-0`} />
      <span className="leading-none">
        Powered by{" "}
        <span
          className={`font-display text-[1.05rem] font-extrabold lowercase ${
            tone === "light"
              ? "text-[var(--brand-canvas)]"
              : "text-[var(--brand-primary-hover)]"
          }`}
        >
          taro
        </span>
      </span>
    </span>
  );
}
