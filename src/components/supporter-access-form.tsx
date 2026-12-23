"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";

interface SupporterAccessFormProps {
  /** When omitted, the user enters their campaign's workspace slug (e.g. on /login). */
  orgSlug?: string;
  orgName?: string;
  turnstileSiteKey: string;
}

export function SupporterAccessForm({
  orgSlug,
  orgName,
  turnstileSiteKey,
}: SupporterAccessFormProps) {
  const [slugInput, setSlugInput] = useState(orgSlug ?? "");
  const [email, setEmail] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const targetSlug = (orgSlug ?? slugInput).trim().toLowerCase();
    if (!targetSlug) {
      setError("Please enter your campaign's workspace link name.");
      return;
    }

    setSubmitting(true);
    setError(null);
    setMessage(null);

    try {
      const res = await fetch(
        `/api/orgs/${encodeURIComponent(targetSlug)}/supporter-access`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email,
            turnstile_token: turnstileToken,
          }),
        },
      );
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to send supporter sign-in link.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setMessage(
        data.message ??
          "If a supporter record exists for that email, a sign-in link has been sent.",
      );
      setEmail("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-4 space-y-3">
      {!turnstileUnavailable ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onLoad={renderTurnstile}
          onError={hideBrokenTurnstile}
        />
      ) : null}

      {!orgSlug ? (
        <div>
          <label
            htmlFor="supporter-org-slug"
            className="block text-xs font-semibold text-[var(--brand-ink)]"
          >
            Campaign workspace slug
          </label>
          <input
            id="supporter-org-slug"
            type="text"
            required
            value={slugInput}
            onChange={(e) => setSlugInput(e.target.value)}
            placeholder="maple-valley-neighbors"
            className="mt-1 min-h-[42px] w-full rounded-lg border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex-1">
          <label
            htmlFor={orgSlug ? `supporter-email-${orgSlug}` : "supporter-email"}
            className="sr-only"
          >
            Email address
          </label>
          <input
            id={orgSlug ? `supporter-email-${orgSlug}` : "supporter-email"}
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={
              orgName
                ? `Email you used with ${orgName}`
                : "Email you used to RSVP"
            }
            className="min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-xl border border-[var(--brand-primary)] bg-[var(--brand-surface)] px-4 text-sm font-semibold text-[var(--brand-primary-hover)] hover:bg-[var(--brand-primary)] hover:text-white disabled:opacity-60"
        >
          {submitting ? "Sending..." : "Email supporter link"}
        </button>
      </div>

      {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-950"
        >
          {error}
        </p>
      ) : null}

      {message ? (
        <p
          role="status"
          className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-950"
        >
          {message}
        </p>
      ) : null}
    </form>
  );
}
