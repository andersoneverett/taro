"use client";

import { useState } from "react";
import { QrCodeSvg } from "@/components/qr-code-svg";

interface PublicEventShareStripProps {
  title: string;
  eventUrl: string;
}

export function PublicEventShareStrip({
  title,
  eventUrl,
}: PublicEventShareStripProps) {
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(eventUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  }

  async function handleShare() {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({
          title,
          url: eventUrl,
        });
        return;
      } catch {
        // User canceled share dialog or platform rejected; fall through to copy.
      }
    }
    await copyUrl();
  }

  const mailtoHref = `mailto:?subject=${encodeURIComponent(`Join me: ${title}`)}&body=${encodeURIComponent(`I thought you might be interested in volunteering for ${title}.\n\nRSVP here: ${eventUrl}`)}`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleShare()}
          className="inline-flex min-h-[40px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] transition-colors hover:bg-[var(--brand-surface)]"
        >
          Share
        </button>
        <button
          type="button"
          onClick={() => void copyUrl()}
          className="inline-flex min-h-[40px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] transition-colors hover:bg-[var(--brand-surface)]"
        >
          {copied ? "Link copied ✓" : "Copy link"}
        </button>
        <a
          href={mailtoHref}
          className="inline-flex min-h-[40px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-xs font-semibold text-[var(--brand-ink)] transition-colors hover:bg-[var(--brand-surface)]"
        >
          Email
        </a>
        <button
          type="button"
          aria-expanded={showQr}
          onClick={() => setShowQr((prev) => !prev)}
          className={`inline-flex min-h-[40px] items-center rounded-full border px-4 text-xs font-semibold transition-colors ${
            showQr
              ? "border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white"
              : "border-[var(--brand-border-strong)] bg-white text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Share QR code
        </button>
      </div>

      {showQr ? (
        <div className="inline-flex flex-col items-center gap-2 rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm">
          <QrCodeSvg value={eventUrl} size={176} label={`QR code for ${title}`} />
          <p className="max-w-[180px] text-center text-[11px] text-[var(--brand-muted)]">
            Scan to open this event page and RSVP without an account.
          </p>
        </div>
      ) : null}
    </div>
  );
}
