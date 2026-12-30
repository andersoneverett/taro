"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";

interface MeLoginFormProps {
  turnstileSiteKey: string;
}

export function MeLoginForm({ turnstileSiteKey }: MeLoginFormProps) {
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
        action: "me_login",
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
    setMessage(null);

    try {
      const res = await fetch("/api/public/me-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          turnstile_token: turnstileToken,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Unable to send sign-in link right now.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setMessage(
        data.message ??
          "If a volunteer record exists for that email, a sign-in link has been sent.",
      );
      setEmail("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-4">
      {!turnstileUnavailable ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onLoad={renderTurnstile}
          onError={hideBrokenTurnstile}
        />
      ) : null}

      <div>
        <label
          htmlFor="me-login-email"
          className="block text-sm font-medium text-[var(--brand-ink)]"
        >
          Email address
        </label>
        <input
          id="me-login-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="mt-1.5 w-full rounded-xl border border-[var(--brand-border)] bg-white px-4 py-3 text-base text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
        />
      </div>

      {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {message ? (
        <p
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-950"
        >
          {message}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-full bg-[var(--brand-primary)] px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
      >
        {submitting ? "Sending link..." : "Email me a sign-in link"}
      </button>
    </form>
  );
}
