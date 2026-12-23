"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface MfaSetupFormProps {
  next?: string;
}

export function MfaSetupForm({ next }: MfaSetupFormProps) {
  const router = useRouter();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function enroll() {
      try {
        const res = await fetch("/api/mfa/enroll", { method: "POST" });
        const data = (await res.json()) as {
          factorId?: string;
          qrCode?: string;
          secret?: string;
          code?: string;
          error?: string;
        };
        if (!active) {
          return;
        }
        if (res.status === 409 && data.code === "already_enrolled") {
          const target = next
            ? `/mfa/verify?next=${encodeURIComponent(next)}`
            : "/mfa/verify";
          router.replace(target);
          return;
        }
        if (!res.ok || !data.factorId) {
          setError(data.error ?? "Unable to start MFA enrollment.");
          return;
        }
        setFactorId(data.factorId);
        setQrCode(data.qrCode ?? null);
        setSecret(data.secret ?? null);
      } catch {
        if (active) {
          setError("Network error while setting up authenticator app.");
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }
    void enroll();
    return () => {
      active = false;
    };
  }, [next, router]);

  async function handleVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!factorId) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ factorId, code: code.trim(), next }),
      });
      const data = (await res.json()) as {
        redirectTo?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Invalid verification code.");
        return;
      }
      router.replace(data.redirectTo ?? "/app");
      router.refresh();
    } catch {
      setError("Network error while verifying code.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <p className="mt-6 text-sm text-[var(--brand-muted)]">
        Preparing your authenticator setup...
      </p>
    );
  }

  return (
    <div className="mt-6 space-y-5">
      {qrCode ? (
        <div className="flex flex-col items-center rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
          {/* GoTrue returns a data URI or inline SVG for QR display */}
          {qrCode.startsWith("data:") ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrCode}
              alt="Authenticator app (2FA) QR code"
              width={192}
              height={192}
              className="rounded-lg bg-white p-2"
            />
          ) : (
            <div
              className="rounded-lg bg-white p-2"
              aria-label="Authenticator app (2FA) QR code"
            >
              <p className="text-xs text-[var(--brand-muted)]">
                Use the manual setup key below in your authenticator app.
              </p>
            </div>
          )}
          {secret ? (
            <div className="mt-3 w-full text-center">
              <p className="text-xs font-medium text-[var(--brand-muted)]">
                Manual setup key
              </p>
              <code className="mt-1 inline-block break-all rounded bg-white px-2.5 py-1 font-mono text-xs text-[var(--brand-ink)] border border-[var(--brand-border)]">
                {secret}
              </code>
            </div>
          ) : null}
        </div>
      ) : null}

      <form onSubmit={handleVerify} className="space-y-4">
        <div>
          <label
            htmlFor="totp-setup-code"
            className="block text-sm font-medium text-[var(--brand-ink)]"
          >
            6-digit code from your authenticator app
          </label>
          <input
            id="totp-setup-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            placeholder="123456"
            className="mt-1.5 w-full rounded-lg border border-[var(--brand-border)] bg-white px-4 py-3 text-center font-mono text-lg tracking-widest text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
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

        <button
          type="submit"
          disabled={submitting || !factorId}
          className="w-full rounded-lg bg-[var(--brand-primary)] px-4 py-3 text-base font-semibold text-white transition-colors hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
        >
          {submitting ? "Verifying..." : "Verify & Enable Authenticator"}
        </button>
      </form>
    </div>
  );
}

interface MfaVerifyFormProps {
  factorId?: string;
  next?: string;
}

export function MfaVerifyForm({ factorId, next }: MfaVerifyFormProps) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(factorId ? { factorId } : {}),
          code: code.trim(),
          next,
        }),
      });
      const data = (await res.json()) as {
        redirectTo?: string;
        error?: string;
      };
      if (!res.ok) {
        setError(data.error ?? "Invalid verification code.");
        return;
      }
      router.replace(data.redirectTo ?? "/app");
      router.refresh();
    } catch {
      setError("Network error while verifying code.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-4">
      <div>
        <label
          htmlFor="totp-verify-code"
          className="block text-sm font-medium text-[var(--brand-ink)]"
        >
          6-digit verification code
        </label>
        <input
          id="totp-verify-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          required
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          placeholder="123456"
          className="mt-1.5 w-full rounded-lg border border-[var(--brand-border)] bg-white px-4 py-3 text-center font-mono text-lg tracking-widest text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/20"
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

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-lg bg-[var(--brand-primary)] px-4 py-3 text-base font-semibold text-white transition-colors hover:bg-[var(--brand-primary-hover)] disabled:opacity-60"
      >
        {submitting ? "Verifying..." : "Verify & Continue"}
      </button>
    </form>
  );
}
