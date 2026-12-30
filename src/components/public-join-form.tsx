"use client";

import Link from "next/link";
import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";
import { getContrastInk } from "@/lib/ui/format";

interface PublicJoinFormProps {
  orgSlug: string;
  orgName: string;
  brandColor: string;
  turnstileSiteKey: string;
}

export function PublicJoinForm({
  orgSlug,
  orgName,
  brandColor,
  turnstileSiteKey,
}: PublicJoinFormProps) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [wardPrecinct, setWardPrecinct] = useState("");
  const [preferredLanguage, setPreferredLanguage] = useState("");
  const [emailUpdatesOptIn, setEmailUpdatesOptIn] = useState(false);
  const [website, setWebsite] = useState(""); // honeypot
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const buttonInk = getContrastInk(brandColor);

  const hideBrokenTurnstile = useCallback(() => {
    if (widgetIdRef.current && window.turnstile?.remove) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {
        // Ignore cleanup errors.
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
        action: "join",
        callback: (token: string) => setTurnstileToken(token),
        "expired-callback": () => setTurnstileToken(""),
        "error-callback": () => {
          hideBrokenTurnstile();
          return true;
        },
        "unsupported-callback": () => {
          hideBrokenTurnstile();
        },
      } as Parameters<NonNullable<typeof window.turnstile>["render"]>[1]);
    } catch {
      queueMicrotask(hideBrokenTurnstile);
    }
  }, [hideBrokenTurnstile, turnstileSiteKey, turnstileUnavailable]);

  useEffect(() => {
    renderTurnstile();
  }, [renderTurnstile]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const qs =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search)
          : null;
      const attr: Record<string, string> = {};
      if (qs) {
        const ref = qs.get("ref")?.trim();
        const src = qs.get("src")?.trim() || qs.get("source_code")?.trim();
        const utmSource = qs.get("utm_source")?.trim();
        const utmMedium = qs.get("utm_medium")?.trim();
        const utmCampaign = qs.get("utm_campaign")?.trim();
        if (ref) attr.referral_code = ref;
        if (src) attr.source_code = src;
        if (utmSource) attr.utm_source = utmSource;
        if (utmMedium) attr.utm_medium = utmMedium;
        if (utmCampaign) attr.utm_campaign = utmCampaign;
      }

      const res = await fetch(`/api/public/${orgSlug}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: firstName,
          last_name: lastName,
          email,
          phone: phone.trim() ? phone.trim() : null,
          ward_precinct: wardPrecinct.trim() ? wardPrecinct.trim() : null,
          preferred_language: preferredLanguage.trim()
            ? preferredLanguage.trim()
            : null,
          email_updates_opt_in: emailUpdatesOptIn,
          website,
          turnstile_token: turnstileToken,
          ...attr,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "We couldn't complete your signup. Please try again.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setDone(true);
    } catch {
      setError("Network error while submitting your signup. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (done) {
    return (
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-accent)]/40 bg-white shadow-md">
        <div className="flex items-center gap-3 bg-[var(--brand-accent)] px-6 py-4 text-white">
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/20 text-sm font-bold"
            aria-hidden="true"
          >
            ✓
          </span>
          <h2 className="text-lg font-bold">Thanks for joining {orgName}!</h2>
        </div>
        <div className="space-y-4 p-6">
          <p className="text-sm leading-relaxed text-[var(--brand-muted)]">
            We&apos;ve received your volunteer signup. Ready to pitch in right
            away? Check out upcoming shifts below.
          </p>
          <Link
            href={`/${orgSlug}`}
            className="inline-flex min-h-[44px] items-center rounded-xl px-5 text-sm font-semibold shadow-sm hover:opacity-90"
            style={{ backgroundColor: brandColor, color: buttonInk }}
          >
            Browse upcoming events →
          </Link>
        </div>
      </section>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-md sm:p-8"
    >
      {!turnstileUnavailable ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onLoad={renderTurnstile}
          onError={hideBrokenTurnstile}
        />
      ) : null}

      {/* Hidden honeypot field */}
      <div className="hidden" aria-hidden="true">
        <label htmlFor="join-website">Website</label>
        <input
          id="join-website"
          name="website"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="join-first-name" className="block text-xs font-semibold text-[var(--brand-ink)]">
            First name
          </label>
          <input
            id="join-first-name"
            required
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="join-last-name" className="block text-xs font-semibold text-[var(--brand-ink)]">
            Last name
          </label>
          <input
            id="join-last-name"
            required
            autoComplete="family-name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="join-email" className="block text-xs font-semibold text-[var(--brand-ink)]">
            Email address
          </label>
          <input
            id="join-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="join-phone" className="block text-xs font-semibold text-[var(--brand-ink)]">
            Phone <span className="font-normal text-[var(--brand-muted)]">(optional, e.g. +12025550123)</span>
          </label>
          <input
            id="join-phone"
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+12025550123"
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="join-ward" className="block text-xs font-semibold text-[var(--brand-ink)]">
            Neighborhood / Precinct <span className="font-normal text-[var(--brand-muted)]">(optional)</span>
          </label>
          <input
            id="join-ward"
            value={wardPrecinct}
            onChange={(e) => setWardPrecinct(e.target.value)}
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
        <div>
          <label htmlFor="join-language" className="block text-xs font-semibold text-[var(--brand-ink)]">
            Preferred language <span className="font-normal text-[var(--brand-muted)]">(optional)</span>
          </label>
          <input
            id="join-language"
            value={preferredLanguage}
            onChange={(e) => setPreferredLanguage(e.target.value)}
            placeholder="English"
            className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
        <input
          type="checkbox"
          checked={emailUpdatesOptIn}
          onChange={(e) => setEmailUpdatesOptIn(e.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[var(--brand-primary)]"
        />
        <span className="text-xs leading-relaxed text-[var(--brand-ink)]">
          Yes, send me campaign updates and volunteer opportunities from{" "}
          <strong>{orgName}</strong>. You can unsubscribe anytime.
        </span>
      </label>

      {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="min-h-[48px] w-full rounded-xl px-5 text-base font-semibold shadow-sm transition-opacity hover:opacity-92 disabled:opacity-60"
        style={{ backgroundColor: brandColor, color: buttonInk }}
      >
        {submitting ? "Signing you up..." : `Join ${orgName}`}
      </button>
    </form>
  );
}
