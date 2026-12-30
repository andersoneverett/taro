"use client";

import { useState } from "react";

interface CopyPublicUrlButtonProps {
  orgSlug: string;
  label?: string;
  copiedLabel?: string;
}

export function CopyPublicUrlButton({
  orgSlug,
  label = "Copy public URL",
  copiedLabel = "Public URL copied",
}: CopyPublicUrlButtonProps) {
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
      className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
    >
      <span>{copied ? copiedLabel : label}</span>
    </button>
  );
}
