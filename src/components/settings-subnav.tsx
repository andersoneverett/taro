import Link from "next/link";

interface SettingsSubnavProps {
  orgSlug: string;
  active: "general" | "win-plan" | "emails" | "team";
  canManageSettings: boolean;
}

export function SettingsSubnav({
  orgSlug,
  active,
  canManageSettings,
}: SettingsSubnavProps) {
  const tabs: Array<{
    key: "general" | "win-plan" | "emails" | "team";
    label: string;
    href: string;
    show: boolean;
  }> = [
    {
      key: "general",
      label: "General",
      href: `/app/${orgSlug}/settings`,
      show: canManageSettings,
    },
    {
      key: "win-plan",
      label: "Win Plan",
      href: `/app/${orgSlug}/win-plan`,
      show: true,
    },
    {
      key: "emails",
      label: "Emails",
      href: `/app/${orgSlug}/settings/emails`,
      show: true,
    },
    {
      key: "team",
      label: "Team",
      href: `/app/${orgSlug}/members`,
      show: canManageSettings,
    },
  ];

  return (
    <nav
      aria-label="Settings sections"
      className="flex flex-wrap items-center gap-2 border-b border-[var(--brand-border)] pb-3"
    >
      {tabs
        .filter((t) => t.show)
        .map((tab) => {
          const isCurrent = tab.key === active;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              aria-current={isCurrent ? "page" : undefined}
              className={`inline-flex min-h-[38px] items-center rounded-lg px-4 text-sm font-medium transition-colors ${
                isCurrent
                  ? "bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                  : "border border-[var(--brand-border)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
    </nav>
  );
}
