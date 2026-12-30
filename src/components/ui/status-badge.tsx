import { getStatusToken, type SemanticStatusKey } from "@/lib/ui/status-badges";

interface StatusBadgeProps {
  status: string;
  label?: string;
  className?: string;
}

export function StatusBadge({ status, label, className = "" }: StatusBadgeProps) {
  const token = getStatusToken(status);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold tracking-wide uppercase ${token.badgeClass} ${className}`}
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${token.dotClass}`}
        aria-hidden="true"
      />
      <span>{label ?? token.label}</span>
    </span>
  );
}

interface StatusLegendProps {
  statuses: ReadonlyArray<SemanticStatusKey>;
  className?: string;
}

/**
 * D7: Compact inline color legend displayed wherever multiple statuses appear.
 */
export function StatusLegend({ statuses, className = "" }: StatusLegendProps) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium text-[var(--brand-muted)] ${className}`}
      aria-label="Status color legend"
    >
      {statuses.map((key) => {
        const token = getStatusToken(key);
        return (
          <span key={key} className="inline-flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${token.dotClass}`}
              aria-hidden="true"
            />
            <span>{token.label}</span>
          </span>
        );
      })}
    </div>
  );
}
