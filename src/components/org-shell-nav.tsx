"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { TaroMark } from "@/components/brand";
import { ReportProblemModal } from "@/components/report-problem-modal";
import { getContrastInk } from "@/lib/ui/format";

interface SupporterWorkspaceOption {
  slug: string;
  name: string;
}

interface OrgShellNavProps {
  orgSlug: string;
  orgName: string;
  brandColor: string;
  logoUrl?: string | null;
  role: "admin" | "organizer" | "platform_admin" | "supporter";
  supporterWorkspaces?: SupporterWorkspaceOption[];
  dueFollowUpsCount?: number;
}

interface NavItem {
  href: string;
  label: string;
  exact?: boolean;
}

export function OrgShellNav({
  orgSlug,
  orgName,
  brandColor,
  logoUrl,
  role,
  supporterWorkspaces = [],
  dueFollowUpsCount = 0,
}: OrgShellNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);

  const isSupporter = role === "supporter";
  const overviewHref = isSupporter ? `/app/${orgSlug}/me` : `/app/${orgSlug}`;
  const badgeInk = getContrastInk(brandColor);

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.replace(isSupporter ? "/me" : "/login");
    router.refresh();
  }

  // Volunteer portal keeps a compact top bar with a multi-campaign switcher when linked to 2+ orgs.
  if (isSupporter) {
    return (
      <header className="sticky top-0 z-20 border-b border-[var(--brand-border)] bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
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
              <p className="text-xs text-[var(--brand-muted)]">
                Volunteer Portal
              </p>
            </div>
          </div>

          <nav
            className="flex flex-wrap items-center gap-2"
            aria-label="Volunteer navigation"
          >
            {supporterWorkspaces.length >= 2 ? (
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="volunteer-campaign-switcher"
                  className="sr-only"
                >
                  Switch campaign
                </label>
                <select
                  id="volunteer-campaign-switcher"
                  value={orgSlug}
                  onChange={(e) => {
                    router.push(`/app/${e.target.value}/me`);
                  }}
                  className="min-h-[36px] rounded-lg border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-2.5 text-xs font-semibold text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
                >
                  {supporterWorkspaces.map((ws) => (
                    <option key={ws.slug} value={ws.slug}>
                      {ws.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <Link
              href={`/app/${orgSlug}/me`}
              className={`inline-flex min-h-[36px] items-center rounded-lg px-3 text-sm font-medium transition-colors ${
                pathname === `/app/${orgSlug}/me`
                  ? "bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                  : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              }`}
            >
              Your Impact
            </Link>
            <Link
              href={`/${orgSlug}`}
              className="inline-flex min-h-[36px] items-center rounded-lg px-3 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
            >
              Events
            </Link>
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

  const canManageSettings = role === "admin" || role === "platform_admin";
  const roleLabel =
    role === "platform_admin"
      ? "Platform Admin"
      : role === "admin"
        ? "Admin"
        : "Organizer";

  const mainLinks: NavItem[] = [
    { href: `/app/${orgSlug}`, label: "Overview", exact: true },
    { href: `/app/${orgSlug}/people`, label: "People" },
    { href: `/app/${orgSlug}/events`, label: "Events" },
    { href: `/app/${orgSlug}/calling`, label: "Calling" },
    { href: `/app/${orgSlug}/broadcasts`, label: "Broadcasts" },
  ];

  const settingsLinks: NavItem[] = [
    ...(canManageSettings
      ? [{ href: `/app/${orgSlug}/settings`, label: "General", exact: true }]
      : []),
    { href: `/app/${orgSlug}/win-plan`, label: "Win Plan" },
    { href: `/app/${orgSlug}/settings/emails`, label: "Emails" },
    ...(canManageSettings
      ? [{ href: `/app/${orgSlug}/members`, label: "Team" }]
      : []),
  ];

  function isActive(item: NavItem): boolean {
    if (item.exact) {
      return pathname === item.href;
    }
    return pathname === item.href || pathname.startsWith(`${item.href}/`);
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white">
      {/* Org Identity */}
      <div className="border-b border-[var(--brand-border)] px-4 py-4">
        <div className="flex items-center gap-2.5">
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
          <div className="min-w-0 flex-1">
            <Link
              href={overviewHref}
              onClick={() => setDrawerOpen(false)}
              className="block truncate text-sm font-bold tracking-tight text-[var(--brand-ink)] hover:text-[var(--brand-primary)]"
            >
              {orgName}
            </Link>
            <span className="mt-0.5 inline-flex rounded-full bg-[var(--brand-surface)] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-[var(--brand-primary-hover)] uppercase">
              {roleLabel}
            </span>
          </div>
        </div>
        <Link
          href="/app?switch=1"
          onClick={() => setDrawerOpen(false)}
          className="mt-3 inline-flex w-full items-center gap-1.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-2.5 py-1.5 text-xs font-semibold text-[var(--brand-primary-hover)] hover:bg-[var(--brand-surface)]"
        >
          <TaroMark variant="primary" height={16} decorative />
          <span className="truncate">Switch workspace</span>
        </Link>
      </div>

      {/* Main & Settings Navigation */}
      <nav
        aria-label="Workspace navigation"
        className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
      >
        <ul className="space-y-1">
          {mainLinks.map((item) => {
            const active = isActive(item);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  onClick={() => setDrawerOpen(false)}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-[38px] items-center justify-between gap-2 rounded-lg px-3 text-sm font-medium transition-colors ${
                    active
                      ? "bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                      : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                  }`}
                >
                  <span>{item.label}</span>
                  {item.label === "People" && dueFollowUpsCount > 0 ? (
                    <span
                      className={`inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                        active
                          ? "bg-white/25 text-white"
                          : "bg-amber-100 text-amber-950"
                      }`}
                      title={`${dueFollowUpsCount} follow-up${dueFollowUpsCount === 1 ? "" : "s"} due`}
                    >
                      {dueFollowUpsCount > 99 ? "99+" : dueFollowUpsCount}
                    </span>
                  ) : null}
                </Link>
              </li>
            );
          })}
        </ul>

        <div>
          <p className="px-3 pb-1.5 text-[11px] font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Settings
          </p>
          <ul className="space-y-1">
            {settingsLinks.map((item) => {
              const active = isActive(item);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setDrawerOpen(false)}
                    aria-current={active ? "page" : undefined}
                    className={`flex min-h-[36px] items-center rounded-lg px-3 text-sm font-medium transition-colors ${
                      active
                        ? "bg-[var(--brand-primary)] font-semibold text-white shadow-sm"
                        : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                    }`}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>

      {/* Pinned Bottom Actions (no operator console links in organizer shell) */}
      <div className="space-y-1 border-t border-[var(--brand-border)] px-3 py-3">
        <Link
          href="/me"
          onClick={() => setDrawerOpen(false)}
          className="flex min-h-[36px] items-center rounded-lg px-3 text-xs font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
        >
          My volunteer shifts (/me)
        </Link>
        <Link
          href="/docs"
          onClick={() => setDrawerOpen(false)}
          className="flex min-h-[36px] items-center rounded-lg px-3 text-xs font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
        >
          Docs
        </Link>
        <button
          type="button"
          onClick={() => {
            setDrawerOpen(false);
            setReportOpen(true);
          }}
          className="flex min-h-[36px] w-full items-center rounded-lg px-3 text-left text-xs font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
        >
          Report a problem
        </button>
        <button
          type="button"
          onClick={handleLogout}
          className="flex min-h-[36px] w-full items-center rounded-lg px-3 text-left text-xs font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)] hover:text-[var(--brand-ink)]"
        >
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop 220px Fixed Left Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:block lg:w-[220px] lg:border-r lg:border-[var(--brand-border)] lg:bg-white">
        {sidebarContent}
      </aside>

      {/* Mobile Top Bar */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-[var(--brand-border)] bg-white/95 px-4 py-3 backdrop-blur lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              aria-hidden="true"
              className="h-7 w-7 shrink-0 rounded-lg border border-[var(--brand-border)] bg-white object-contain p-0.5"
            />
          ) : (
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-black/15 text-xs font-bold"
              style={{ backgroundColor: brandColor, color: badgeInk }}
              aria-hidden="true"
            >
              {orgName.slice(0, 1).toUpperCase()}
            </span>
          )}
          <Link
            href={overviewHref}
            className="truncate text-sm font-bold text-[var(--brand-ink)]"
          >
            {orgName}
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
          aria-label="Open navigation menu"
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Menu
        </button>
      </header>

      {/* Mobile Slide-Over Drawer */}
      {drawerOpen ? (
        <div
          className="fixed inset-0 z-40 lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Workspace menu"
        >
          <div
            className="fixed inset-0 bg-[#1B1426]/40"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <div className="fixed inset-y-0 left-0 flex w-[260px] max-w-[85vw] flex-col border-r border-[var(--brand-border)] bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-[var(--brand-border)] px-4 py-2.5">
              <span className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                Navigation
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--brand-border)] text-xs font-semibold text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
              >
                ✕
              </button>
            </div>
            <div className="min-h-0 flex-1">{sidebarContent}</div>
          </div>
        </div>
      ) : null}

      <ReportProblemModal
        orgSlug={orgSlug}
        open={reportOpen}
        onClose={() => setReportOpen(false)}
      />
    </>
  );
}
