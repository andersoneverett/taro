"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { TaroMark } from "@/components/brand";
import { getContrastInk } from "@/lib/ui/format";

interface OrgShellNavProps {
  orgSlug: string;
  orgName: string;
  brandColor: string;
  logoUrl?: string | null;
  role: "admin" | "organizer" | "platform_admin" | "supporter";
  isPlatformAdmin: boolean;
}

export function OrgShellNav({
  orgSlug,
  orgName,
  brandColor,
  logoUrl,
  role,
  isPlatformAdmin,
}: OrgShellNavProps) {
  const pathname = usePathname();
  const router = useRouter();

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace("/login");
    router.refresh();
  }

  const isSupporter = role === "supporter";
  const overviewHref = isSupporter ? `/app/${orgSlug}/me` : `/app/${orgSlug}`;
  const badgeInk = getContrastInk(brandColor);
  const links = isSupporter
    ? [
        { href: `/app/${orgSlug}/me`, label: "Your Impact" },
        { href: `/${orgSlug}`, label: "Events" },
      ]
    : [
        { href: overviewHref, label: "Overview" },
        { href: `/app/${orgSlug}/win-plan`, label: "Win Plan" },
        { href: `/app/${orgSlug}/field-log`, label: "Field Log" },
        { href: `/app/${orgSlug}/events`, label: "Events" },
        { href: `/app/${orgSlug}/calling`, label: "Calling" },
        { href: `/app/${orgSlug}/people`, label: "People" },
        { href: `/app/${orgSlug}/broadcasts`, label: "Broadcasts" },
        { href: `/app/${orgSlug}/settings/emails`, label: "Emails" },
        ...(role === "admin" || role === "platform_admin"
          ? [
              { href: `/app/${orgSlug}/settings`, label: "Settings" },
              { href: `/app/${orgSlug}/members`, label: "Team" },
            ]
          : []),
      ];

  const roleLabel =
    role === "platform_admin"
      ? "Platform Admin"
      : role === "supporter"
        ? "Supporter"
        : role;

  return (
    <header className="sticky top-0 z-20 border-b border-[var(--brand-border)] bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
        <div className="flex items-center gap-3">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              aria-hidden="true"
              className="h-8 w-8 shrink-0 rounded-lg border border-[var(--brand-border)] bg-white object-contain p-0.5 shadow-sm"
            />
          ) : (
            <span
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-black/15 text-xs font-bold shadow-sm"
              style={{ backgroundColor: brandColor, color: badgeInk }}
              aria-hidden="true"
            >
              {orgName.slice(0, 1).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <Link
              href={overviewHref}
              className="block truncate text-base font-bold tracking-tight text-[var(--brand-ink)] hover:text-[var(--brand-primary)]"
            >
              {orgName}
            </Link>
            <div className="flex items-center gap-1.5 text-xs text-[var(--brand-muted)]">
              <span className="truncate font-mono">/{orgSlug}</span>
              <span>·</span>
              <span className="inline-flex rounded-full bg-[var(--brand-surface)] px-2 py-0.5 text-[10px] font-bold tracking-wide text-[var(--brand-primary-hover)] uppercase">
                {roleLabel}
              </span>
            </div>
          </div>
        </div>

        <nav
          className="flex flex-wrap items-center gap-1.5"
          aria-label="Workspace navigation"
        >
          {links.map((link) => {
            const isSettingsRoot = link.href === `/app/${orgSlug}/settings`;
            const active =
              pathname === link.href ||
              (link.href !== overviewHref &&
                !isSettingsRoot &&
                pathname.startsWith(`${link.href}/`));
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`inline-flex min-h-[38px] items-center rounded-lg px-3 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                    : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
          <span
            className="mx-1 hidden h-5 w-px bg-[var(--brand-border)] sm:inline-block"
            aria-hidden="true"
          />
          {!isSupporter ? (
            <Link
              href="/app"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs font-semibold text-[var(--brand-primary-hover)] hover:border-[var(--brand-border)] hover:bg-[var(--brand-surface)]"
            >
              <TaroMark variant="primary" height={20} decorative />
              <span>Workspaces</span>
            </Link>
          ) : null}
          {isPlatformAdmin ? (
            <Link
              href="/admin"
              className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 text-xs font-semibold text-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
            >
              Operator Console
            </Link>
          ) : null}
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex min-h-[36px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-medium text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
          >
            Sign out
          </button>
        </nav>
      </div>
    </header>
  );
}
