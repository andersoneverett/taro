"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";

interface RequestAccessFormProps {
  turnstileSiteKey: string;
}

export function RequestAccessForm({ turnstileSiteKey }: RequestAccessFormProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [organization, setOrganization] = useState("");
  const [raceOrOffice, setRaceOrOffice] = useState("");
  const [message, setMessage] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);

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
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/public/request-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          organization,
          race_or_office: raceOrOffice,
          message,
          turnstile_token: turnstileToken,
        }),
      });
      const data = (await res.json()) as { message?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "We couldn't submit your request. Please try again.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setConfirmation(
        data.message ??
          "Thanks for reaching out. We received your request and will follow up by email.",
      );
    } catch {
      setError("Network error while sending your request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmation) {
    return (
      <div
        role="status"
        className="mt-6 rounded-2xl border border-emerald-300 bg-emerald-50 p-6 text-emerald-950"
      >
        <h2 className="text-lg font-bold">Request received</h2>
        <p className="mt-2 text-sm leading-relaxed">{confirmation}</p>
      </div>
    );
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

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="req-name"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Your name *
          </label>
          <input
            id="req-name"
            type="text"
            required
            autoComplete="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Jordan Rivera"
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="req-email"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Email address *
          </label>
          <input
            id="req-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@campaign.org"
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label
            htmlFor="req-org"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Campaign or organization *
          </label>
          <input
            id="req-org"
            type="text"
            required
            value={organization}
            onChange={(e) => setOrganization(e.target.value)}
            placeholder="Friends of Maple Valley"
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="req-race"
            className="block text-sm font-semibold text-[var(--brand-ink)]"
          >
            Race, office, or focus{" "}
            <span className="font-normal text-[var(--brand-muted)]">(optional)</span>
          </label>
          <input
            id="req-race"
            type="text"
            value={raceOrOffice}
            onChange={(e) => setRaceOrOffice(e.target.value)}
            placeholder="City council, school board, local club..."
            className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="req-message"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          How can Taro help your team?{" "}
          <span className="font-normal text-[var(--brand-muted)]">(optional)</span>
        </label>
        <textarea
          id="req-message"
          rows={4}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="Tell us about your upcoming election date, volunteer events, or calling program."
          className="mt-1.5 w-full rounded-xl border border-[var(--brand-border-strong)] bg-white px-3.5 py-2.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none"
        />
      </div>

      {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[var(--brand-primary)] px-6 text-base font-semibold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60 sm:w-auto"
      >
        {submitting ? "Sending request..." : "Request Workspace Access"}
      </button>
    </form>
  );
}
