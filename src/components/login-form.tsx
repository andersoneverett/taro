"use client";

import { useState, type FormEvent } from "react";

interface LoginFormProps {
  initialError?: string;
}

export function LoginForm({ initialError }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(
    initialError === "invalid_or_expired_link"
      ? "That sign-in link is invalid or has expired. Please request a new one."
      : null,
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    setMessage(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = (await response.json()) as {
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        setError(data.error ?? "Unable to request sign-in link.");
        return;
      }
      setMessage(
        data.message ??
          "If an account exists for that email, a sign-in link has been sent.",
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
      <div>
        <label
          htmlFor="login-email"
          className="block text-sm font-medium text-[var(--brand-ink)]"
        >
          Email address
        </label>
        <input
          id="login-email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@campaign.org"
          className="mt-1.5 w-full rounded-lg border border-[var(--brand-border)] bg-white px-4 py-3 text-base text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      {message ? (
        <p
          role="status"
          className="rounded-lg border border-[var(--brand-accent)]/30 bg-[var(--brand-surface)] px-3.5 py-2.5 text-sm text-[var(--brand-ink)]"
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
