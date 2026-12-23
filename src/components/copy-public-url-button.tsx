"use client";

import { useState } from "react";

interface CopyPublicUrlButtonProps {
  orgSlug: string;
}

export function CopyPublicUrlButton({ orgSlug }: CopyPublicUrlButtonProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const fullUrl =
      typeof window !== "undefined"
        ? `${window.location.origin}/${orgSlug}`
        : `/${orgSlug}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[var(--brand-border)] bg-white px-3.5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
    >
      <span>{copied ? "Public URL copied" : "Copy public URL"}</span>
    </button>
  );
}
