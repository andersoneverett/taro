"use client";

import Link from "next/link";
import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";

interface SelfServeSignupFormProps {
  turnstileSiteKey: string;
  baseHostLabel: string;
}

const ORG_TYPE_OPTIONS = [
  { value: "local_race", label: "City council, school board, or local race" },
  { value: "county_state_race", label: "County or state legislative race" },
  { value: "issue_advocacy", label: "Issue advocacy campaign" },
  { value: "neighborhood_civic", label: "Neighborhood or civic group" },
  { value: "coalition_union", label: "Coalition or union" },
  { value: "other", label: "Other grassroots group" },
] as const;

const TEAM_SIZE_OPTIONS = [
  { value: "solo", label: "Just me" },
  { value: "2_5", label: "2–5 organizers" },
  { value: "6_15", label: "6–15 organizers" },
  { value: "16_50", label: "16–50 organizers" },
  { value: "50_plus", label: "50+ organizers" },
] as const;

function sanitizeHandleInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 63);
}

export function SelfServeSignupForm({
  turnstileSiteKey,
  baseHostLabel,
}: SelfServeSignupFormProps) {
  const [orgName, setOrgName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [orgType, setOrgType] = useState("local_race");
  const [teamSize, setTeamSize] = useState("2_5");
  const [seedSampleData, setSeedSampleData] = useState(true);
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const clientRequestIdRef = useRef<string | null>(null);
  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  const hideBrokenTurnstile = useCallback(() => {
    if (widgetIdRef.current && window.turnstile?.remove) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {
        // Ignore cleanup failures.
      }
      widgetIdRef.current = null;
    }
    setTurnstileToken("");
    setTurnstileUnavailable(true);
  }, []);

  const renderTurnstile = useCallback(() => {
    if (
      turnstileUnavailable ||
      !turnstileRef.current ||
      !window.turnstile ||
      widgetIdRef.current
    ) {
      return;
    }
    try {
      widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: turnstileSiteKey.trim(),
        action: "signup",
        callback: (token: string) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => {
          hideBrokenTurnstile();
          return true;
        },
        "unsupported-callback": () => {
          hideBrokenTurnstile();
        },
      });
    } catch {
      queueMicrotask(hideBrokenTurnstile);
    }
  }, [hideBrokenTurnstile, turnstileSiteKey, turnstileUnavailable]);

  useEffect(() => {
    renderTurnstile();
  }, [renderTurnstile]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    if (!clientRequestIdRef.current) {
      clientRequestIdRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    try {
      const res = await fetch("/api/public/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_request_id: clientRequestIdRef.current,
          email: email.trim(),
          org_name: orgName.trim(),
          slug: slug.trim(),
          org_type: orgType,
          team_size: teamSize,
          seed_sample_data: seedSampleData,
          turnstile_token: turnstileToken,
          website,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not start your workspace signup.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setSubmitted(true);
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <div className="space-y-4 py-4">
        <div
          className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-lg font-bold text-emerald-900"
          aria-hidden="true"
        >
          ✓
        </div>
        <h2 className="text-2xl font-bold text-[var(--brand-ink)]">
          Check your email
        </h2>
        <p className="text-sm leading-relaxed text-[var(--brand-muted)]">
          If that email is eligible for a new workspace, we&apos;ve sent a
          confirmation link to finish creating{" "}
          <strong>{orgName.trim() || "your workspace"}</strong>. Open the link
          to verify your address and launch right into your dashboard.
        </p>
        <p className="text-xs text-[var(--brand-muted)]">
          Already have an account?{" "}
          <Link
            href="/login"
            className="font-semibold text-[var(--brand-primary)] hover:underline"
          >
            Sign in →
          </Link>
        </p>
      </div>
    );
  }

  const handlePreview = slug || "yourcampaign";

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {!turnstileUnavailable ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onLoad={renderTurnstile}
          onError={hideBrokenTurnstile}
        />
      ) : null}

      {/* Hidden honeypot */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor="signup-website">Leave this field blank</label>
        <input
          id="signup-website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div>
        <label
          htmlFor="signup-org-name"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Campaign or group name
        </label>
        <input
          id="signup-org-name"
          type="text"
          required
          minLength={2}
          maxLength={120}
          value={orgName}
          onChange={(e) => {
            const nextName = e.target.value;
            setOrgName(nextName);
            if (!slugTouched) {
              setSlug(sanitizeHandleInput(nextName));
            }
          }}
          placeholder="Maple Valley Neighbors"
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="signup-handle"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Workspace handle
        </label>
        <input
          id="signup-handle"
          type="text"
          required
          minLength={3}
          maxLength={63}
          pattern="[a-z0-9]{3,63}"
          value={slug}
          onChange={(e) => {
            setSlugTouched(true);
            setSlug(sanitizeHandleInput(e.target.value));
          }}
          placeholder="maplevalley"
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 font-mono text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          Public URL preview:{" "}
          <span className="font-mono font-semibold text-[var(--brand-ink)]">
            {handlePreview}.{baseHostLabel}
          </span>{" "}
          (letters and numbers only, no dashes)
        </p>
      </div>

      <div>
        <label
          htmlFor="signup-email"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Your email address
        </label>
        <input
          id="signup-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@campaign.org"
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="signup-org-type"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Group type
          </label>
          <select
            id="signup-org-type"
            value={orgType}
            onChange={(e) => setOrgType(e.target.value)}
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          >
            {ORG_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="signup-team-size"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Team size
          </label>
          <select
            id="signup-team-size"
            value={teamSize}
            onChange={(e) => setTeamSize(e.target.value)}
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          >
            {TEAM_SIZE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <label className="flex items-start gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3.5 text-xs text-[var(--brand-ink)]">
        <input
          type="checkbox"
          checked={seedSampleData}
          onChange={(e) => setSeedSampleData(e.target.checked)}
          className="mt-0.5 h-4 w-4 rounded border-[var(--brand-border-strong)] accent-[var(--brand-primary)]"
        />
        <span>
          <span className="font-semibold">Include starter sample data</span>
          <span className="mt-0.5 block text-[var(--brand-muted)]">
            Adds example events and supporters so you can explore right away.
            You can clear untouched sample rows anytime in Settings.
          </span>
        </span>
      </label>

      {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-sm text-red-950"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-full bg-[var(--brand-primary)] px-6 py-3.5 text-base font-bold text-white shadow-sm transition-colors hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
      >
        {submitting ? "Creating workspace..." : "Create free workspace"}
      </button>

      <p className="text-center text-xs text-[var(--brand-muted)]">
        By creating a workspace you agree to our{" "}
        <Link href="/terms" className="font-semibold underline hover:text-[var(--brand-ink)]">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="font-semibold underline hover:text-[var(--brand-ink)]">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}
