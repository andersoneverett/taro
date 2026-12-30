"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isUsableTurnstileSiteKey } from "@/components/public-rsvp-form";

interface ContactFormProps {
  turnstileSiteKey: string;
}

export function ContactForm({ turnstileSiteKey }: ContactFormProps) {
  const [email, setEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [website, setWebsite] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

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
        action: "contact",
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
      const res = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          subject: subject.trim(),
          body: body.trim(),
          page_path: "/contact",
          turnstile_token: turnstileToken,
          website,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Could not send your message right now.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setSubmitted(true);
      setEmail("");
      setSubject("");
      setBody("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (submitted) {
    return (
      <div className="space-y-3 py-4">
        <p
          role="status"
          className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950"
        >
          Message received — thank you for reaching out. We&apos;ll respond by
          email as soon as we can.
        </p>
        <button
          type="button"
          onClick={() => setSubmitted(false)}
          className="inline-flex min-h-[40px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Send another message
        </button>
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

      <div className="hidden" aria-hidden="true">
        <label htmlFor="contact-website">Leave this blank</label>
        <input
          id="contact-website"
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={website}
          onChange={(e) => setWebsite(e.target.value)}
        />
      </div>

      <div>
        <label
          htmlFor="contact-email"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Your email
        </label>
        <input
          id="contact-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="contact-subject"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Subject
        </label>
        <input
          id="contact-subject"
          type="text"
          required
          maxLength={160}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="Question about Taro"
          className="mt-1.5 min-h-[44px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="contact-body"
          className="block text-sm font-semibold text-[var(--brand-ink)]"
        >
          Message
        </label>
        <textarea
          id="contact-body"
          required
          rows={5}
          minLength={5}
          maxLength={4000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Tell us how we can help."
          className="mt-1.5 w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3.5 py-2.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
        />
        <p className="mt-1 text-right text-xs text-[var(--brand-muted)]">
          {body.length} / 4,000
        </p>
      </div>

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
        className="w-full rounded-full bg-[var(--brand-primary)] px-6 py-3.5 text-base font-bold text-white shadow-sm hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
      >
        {submitting ? "Sending..." : "Send message"}
      </button>
    </form>
  );
}
