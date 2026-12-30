"use client";

import { useState } from "react";
import { QrCodeSvg } from "@/components/qr-code-svg";

interface SupporterShareKitProps {
  orgSlug: string;
  orgName: string;
  orgStatus: "active" | "suspended";
  brandColor: string;
  initialReferralCode: string | null;
  initialHubUrl: string | null;
  initialJoinUrl: string | null;
  recruitedCount: number;
}

export function SupporterShareKit({
  orgSlug,
  orgName,
  orgStatus,
  brandColor,
  initialReferralCode,
  initialHubUrl,
  initialJoinUrl,
  recruitedCount,
}: SupporterShareKitProps) {
  const isSuspended = orgStatus !== "active";
  const [referralCode, setReferralCode] = useState<string | null>(
    initialReferralCode,
  );
  const [hubUrl, setHubUrl] = useState<string | null>(initialHubUrl);
  const [joinUrl, setJoinUrl] = useState<string | null>(initialJoinUrl);
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleGenerateCode() {
    if (isSuspended) return;
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch(`/api/orgs/${orgSlug}/me/referral-code`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        referral_code?: string;
        hub_url?: string;
        join_url?: string;
        error?: string;
      };
      if (!res.ok || !data.referral_code || !data.hub_url || !data.join_url) {
        setError(
          data.error ?? "We couldn't create your personal share link right now.",
        );
        return;
      }
      setReferralCode(data.referral_code);
      setHubUrl(data.hub_url);
      setJoinUrl(data.join_url);
    } catch {
      setError("Network error while creating your share link.");
    } finally {
      setGenerating(false);
    }
  }

  async function handleCopy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      setError("Could not copy automatically. Select the text and copy manually.");
    }
  }

  const textBlurb = joinUrl
    ? `Hey! I'm volunteering with ${orgName}. If you want to pitch in too, sign up here: ${joinUrl}`
    : "";
  const socialBlurb = hubUrl
    ? `Proud to volunteer with ${orgName}! Join us at an upcoming event or add your name to the team: ${hubUrl}`
    : "";

  return (
    <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p
            className="text-xs font-bold tracking-widest uppercase"
            style={{ color: brandColor }}
          >
            Personal Share Kit
          </p>
          <h2 className="mt-1 text-lg font-bold text-[var(--brand-ink)]">
            Invite Friends to Volunteer
          </h2>
          <p className="mt-1 text-sm text-[var(--brand-muted)]">
            Share your personal link or QR code. Any volunteer who signs up through it counts toward your organizing impact.
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-5 py-3 text-center">
          <p className="text-[11px] font-semibold tracking-wide text-[var(--brand-muted)] uppercase">
            Volunteers You&apos;ve Brought
          </p>
          <p
            className="mt-1 text-3xl font-bold"
            style={{ color: brandColor }}
          >
            {recruitedCount}
          </p>
        </div>
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {!referralCode || !hubUrl || !joinUrl ? (
        <div className="mt-5 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-canvas)] p-6 text-center">
          <p className="text-sm font-medium text-[var(--brand-ink)]">
            Ready to invite a friend? Create your personal share link and QR code.
          </p>
          <button
            type="button"
            disabled={isSuspended || generating}
            onClick={() => void handleGenerateCode()}
            className="mt-3 inline-flex min-h-[42px] items-center rounded-xl px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: brandColor }}
          >
            {generating ? "Creating Link..." : "Create My Share Link"}
          </button>
        </div>
      ) : (
        <div className="mt-5 grid gap-6 md:grid-cols-[1fr_auto]">
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Volunteer Join Form Link
              </label>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={joinUrl}
                  aria-label="Personal volunteer join link"
                  className="min-h-[40px] min-w-[200px] flex-1 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 font-mono text-xs text-[var(--brand-ink)]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy("join", joinUrl)}
                  className="min-h-[40px] rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {copiedKey === "join" ? "Copied" : "Copy Link"}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[var(--brand-ink)]">
                Events Hub Link
              </label>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={hubUrl}
                  aria-label="Personal events hub link"
                  className="min-h-[40px] min-w-[200px] flex-1 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3 font-mono text-xs text-[var(--brand-ink)]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy("hub", hubUrl)}
                  className="min-h-[40px] rounded-lg border border-[var(--brand-border)] bg-white px-3.5 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {copiedKey === "hub" ? "Copied" : "Copy Link"}
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                <p className="text-xs font-semibold text-[var(--brand-ink)]">
                  Ready-to-send text
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--brand-muted)]">
                  {textBlurb}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopy("text", textBlurb)}
                  className="mt-2 min-h-[34px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {copiedKey === "text" ? "Copied" : "Copy Text Message"}
                </button>
              </div>
              <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                <p className="text-xs font-semibold text-[var(--brand-ink)]">
                  Ready-to-post blurb
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--brand-muted)]">
                  {socialBlurb}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopy("social", socialBlurb)}
                  className="mt-2 min-h-[34px] rounded-lg border border-[var(--brand-border)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
                >
                  {copiedKey === "social" ? "Copied" : "Copy Post"}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <QrCodeSvg
              value={joinUrl}
              size={148}
              label={`QR code for your ${orgName} volunteer invite link`}
            />
            <p className="mt-2 text-center text-[11px] font-medium text-[var(--brand-muted)]">
              Scan to join the team
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
