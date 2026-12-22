"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";

interface OrgShellNavProps {
  orgSlug: string;
  orgName: string;
  brandColor: string;
  role: "admin" | "organizer";
  isPlatformAdmin: boolean;
}

export function OrgShellNav({
  orgSlug,
  orgName,
  brandColor,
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

  const links = [
    { href: `/app/${orgSlug}`, label: "Overview" },
    { href: `/app/${orgSlug}/events`, label: "Events" },
    ...(role === "admin"
      ? [
          { href: `/app/${orgSlug}/people`, label: "People" },
          { href: `/app/${orgSlug}/settings`, label: "Settings" },
          { href: `/app/${orgSlug}/members`, label: "Team" },
        ]
      : []),
  ];

  return (
    <header className="border-b border-[var(--brand-border)] bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div className="flex items-center gap-3">
          <span
            className="inline-block h-4 w-4 rounded-full border border-black/10"
            style={{ backgroundColor: brandColor }}
            aria-hidden="true"
          />
          <div>
            <Link
              href={`/app/${orgSlug}`}
              className="text-base font-bold text-[var(--brand-ink)]"
            >
              {orgName}
            </Link>
            <p className="text-xs text-[var(--brand-muted)]">
              /{orgSlug} · {role}
            </p>
          </div>
        </div>

        <nav className="flex flex-wrap items-center gap-2">
          {links.map((link) => {
            const active = pathname === link.href;
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-[var(--brand-primary)] text-white"
                    : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
          {isPlatformAdmin ? (
            <Link
              href="/admin"
              className="rounded-lg border border-[var(--brand-border)] px-3 py-2 text-xs font-medium text-[var(--brand-primary)] hover:bg-[var(--brand-surface)]"
            >
              /admin
            </Link>
          ) : null}
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-lg border border-[var(--brand-border)] px-3 py-2 text-xs font-medium text-[var(--brand-muted)] hover:bg-[var(--brand-surface)]"
          >
            Sign out
          </button>
        </nav>
      </div>
    </header>
  );
}
