"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function MeSignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function handleSignOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/me");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={handleSignOut}
      className="inline-flex min-h-[38px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
    >
      {busy ? "Signing out..." : "Sign out"}
    </button>
  );
}
