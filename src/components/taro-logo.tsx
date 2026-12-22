interface TaroMarkProps {
  className?: string;
  title?: string;
}

/**
 * Dead-simple primary Taro mark: clear cup, flat taro tea, five big pearls,
 * and one thick solid sage straw on a clean diagonal through the lid.
 * Three flat colors plus white negative space; favicon- and print-friendly.
 */
export function TaroMark({ className = "h-10 w-9", title }: TaroMarkProps) {
  return (
    <svg
      viewBox="0 0 240 280"
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      <path
        d="M52 113 L188 113 L172 252 Q170 270 151 270 L89 270 Q70 270 68 252 Z"
        fill="#FFFFFF"
      />
      <path
        d="M63 164 L177 164 L169 248 Q168 261 154 261 L86 261 Q72 261 71 248 Z"
        fill="#5B3E8C"
      />
      <rect
        x="132"
        y="4"
        width="34"
        height="154"
        rx="17"
        fill="#2E6F5E"
        transform="rotate(18 149 81)"
      />
      <circle cx="91" cy="238" r="16" fill="#472F70" />
      <circle cx="120" cy="248" r="17" fill="#472F70" />
      <circle cx="149" cy="238" r="16" fill="#472F70" />
      <circle cx="105" cy="219" r="14" fill="#472F70" />
      <circle cx="136" cy="219" r="14" fill="#472F70" />
      <path
        d="M48 92 C56 58 84 42 120 42 C156 42 184 58 192 92"
        fill="none"
        stroke="#472F70"
        strokeWidth="13"
        strokeLinejoin="round"
      />
      <rect x="36" y="88" width="168" height="25" rx="12" fill="#472F70" />
      <path
        d="M52 113 L188 113 L172 252 Q170 270 151 270 L89 270 Q70 270 68 252 Z"
        fill="none"
        stroke="#472F70"
        strokeWidth="13"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface TaroLogoProps {
  className?: string;
  markClassName?: string;
  showTagline?: boolean;
}

export function TaroLogo({
  className = "",
  markClassName = "h-11 w-10",
  showTagline = false,
}: TaroLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <TaroMark className={`${markClassName} shrink-0`} />
      <span className="leading-none">
        <span className="font-display block text-[1.65rem] font-extrabold tracking-tight text-[var(--brand-primary-hover)]">
          Taro
        </span>
        {showTagline ? (
          <span className="mt-1 block text-xs font-semibold text-[var(--brand-muted)]">
            Volunteer events, made friendly.
          </span>
        ) : null}
      </span>
    </span>
  );
}

export function PoweredByTaro({
  className = "",
  markClassName = "h-7 w-6",
}: {
  className?: string;
  markClassName?: string;
}) {
  return (
    <span
      className={`inline-flex items-center justify-center gap-2 text-xs font-semibold text-[var(--brand-muted)] ${className}`}
    >
      <TaroMark className={`${markClassName} shrink-0`} />
      <span>
        Powered by{" "}
        <span className="font-display text-sm font-extrabold text-[var(--brand-primary-hover)]">
          Taro
        </span>
      </span>
    </span>
  );
}
