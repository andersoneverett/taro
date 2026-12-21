"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useRef, useState, type FormEvent } from "react";

interface ShiftOption {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  taken_spots: number;
}

interface PublicRsvpFormProps {
  orgSlug: string;
  eventId: string;
  brandColor: string;
  orgTimezone: string;
  turnstileSiteKey: string;
  shifts: ShiftOption[];
}

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          callback: (token: string) => void;
          "expired-callback"?: () => void;
        },
      ) => string;
      reset?: (widgetId: string) => void;
    };
  }
}

export function PublicRsvpForm({
  orgSlug,
  eventId,
  brandColor,
  orgTimezone,
  turnstileSiteKey,
  shifts,
}: PublicRsvpFormProps) {
  const [selectedShiftIds, setSelectedShiftIds] = useState<string[]>([]);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    managePath: string;
    addressText: string | null;
    joinUrl: string | null;
  } | null>(null);

  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);

  function renderTurnstile() {
    if (!turnstileRef.current || !window.turnstile || widgetIdRef.current) {
      return;
    }
    widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
      sitekey: turnstileSiteKey,
      callback: (token: string) => setTurnstileToken(token),
      "expired-callback": () => setTurnstileToken(""),
    });
  }

  useEffect(() => {
    renderTurnstile();
  });

  function toggleShift(id: string) {
    setSelectedShiftIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (selectedShiftIds.length === 0) {
      setError("Please select at least one shift.");
      return;
    }
    setSubmitting(true);

    try {
      const res = await fetch(
        `/api/public/${orgSlug}/events/${eventId}/rsvp`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            first_name: firstName,
            last_name: lastName,
            email,
            phone: phone.trim() ? phone.trim() : null,
            shift_ids: selectedShiftIds,
            turnstile_token: turnstileToken,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        code?: string;
        managePath?: string;
        location?: { address_text: string | null; join_url: string | null };
      };
      if (!res.ok) {
        setError(data.error ?? "Unable to submit RSVP.");
        if (widgetIdRef.current && window.turnstile?.reset) {
          window.turnstile.reset(widgetIdRef.current);
          setTurnstileToken("");
        }
        return;
      }
      setConfirmation({
        managePath: data.managePath ?? "/",
        addressText: data.location?.address_text ?? null,
        joinUrl: data.location?.join_url ?? null,
      });
    } catch {
      setError("Network error while submitting RSVP. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmation) {
    return (
      <section className="rounded-2xl border border-[var(--brand-accent)]/30 bg-white p-6 shadow-sm">
        <p className="text-xs font-bold tracking-wider text-[var(--brand-accent)] uppercase">
          RSVP Confirmed
        </p>
        <h2 className="mt-1 text-2xl font-bold text-[var(--brand-ink)]">
          You&apos;re signed up!
        </h2>
        <p className="mt-2 text-sm text-[var(--brand-muted)]">
          A confirmation email with calendar invites is queued. You can also
          manage or cancel your shifts anytime using your private link below.
        </p>

        {confirmation.addressText ? (
          <div className="mt-4 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)] uppercase">
              Event Address
            </p>
            <p className="mt-1 text-sm font-medium text-[var(--brand-ink)]">
              {confirmation.addressText}
            </p>
          </div>
        ) : null}

        {confirmation.joinUrl ? (
          <div className="mt-3 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
            <p className="text-xs font-semibold text-[var(--brand-muted)] uppercase">
              Virtual Join Link
            </p>
            <a
              href={confirmation.joinUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-1 inline-block break-all text-sm font-medium text-[var(--brand-primary)] underline"
            >
              {confirmation.joinUrl}
            </a>
          </div>
        ) : null}

        <Link
          href={confirmation.managePath}
          className="mt-5 inline-block rounded-lg px-5 py-2.5 text-sm font-semibold text-white"
          style={{ backgroundColor: brandColor }}
        >
          Manage My RSVP
        </Link>
      </section>
    );
  }

  const nowMs = Date.now();

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm"
    >
      {/* Turnstile script loads ONLY on the public RSVP page (never on /m/ or /unsubscribe/) */}
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        strategy="afterInteractive"
        onLoad={renderTurnstile}
      />

      <h2 className="text-xl font-bold text-[var(--brand-ink)]">
        Select your shift(s)
      </h2>

      <div className="space-y-2.5">
        {shifts.map((shift) => {
          const ended = Date.parse(shift.ends_at) <= nowMs;
          const cancelled = shift.status !== "active";
          const isFull =
            shift.capacity !== null && shift.taken_spots >= shift.capacity;
          const disabled = ended || cancelled || isFull;
          const remaining =
            shift.capacity !== null
              ? Math.max(0, shift.capacity - shift.taken_spots)
              : null;

          return (
            <label
              key={shift.id}
              className={`flex items-start gap-3 rounded-xl border p-4 transition-colors ${
                disabled
                  ? "cursor-not-allowed border-gray-200 bg-gray-50 opacity-75"
                  : selectedShiftIds.includes(shift.id)
                    ? "cursor-pointer border-[var(--brand-primary)] bg-[var(--brand-surface)]"
                    : "cursor-pointer border-[var(--brand-border)] bg-white hover:bg-[var(--brand-canvas)]"
              }`}
            >
              <input
                type="checkbox"
                disabled={disabled}
                checked={selectedShiftIds.includes(shift.id)}
                onChange={() => toggleShift(shift.id)}
                className="mt-1 h-4 w-4"
              />
              <div className="flex-1">
                <p className="text-sm font-semibold text-[var(--brand-ink)]">
                  {new Date(shift.starts_at).toLocaleString("en-US", {
                    timeZone: orgTimezone,
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}{" "}
                  –{" "}
                  {new Date(shift.ends_at).toLocaleTimeString("en-US", {
                    timeZone: orgTimezone,
                    timeStyle: "short",
                  })}
                </p>
                <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                  {cancelled
                    ? "Cancelled"
                    : ended
                      ? "Ended"
                      : isFull
                        ? "Shift full"
                        : remaining !== null
                          ? `${remaining} spot(s) left (${shift.taken_spots}/${shift.capacity} taken)`
                          : `${shift.taken_spots} signed up`}
                </p>
              </div>
            </label>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            First name
          </label>
          <input
            required
            autoComplete="given-name"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            Last name
          </label>
          <input
            required
            autoComplete="family-name"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            Email
          </label>
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-[var(--brand-ink)]">
            Phone (optional, e.g. +12025550123)
          </label>
          <input
            type="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+12025550123"
            className="mt-1 w-full rounded-lg border border-[var(--brand-border)] px-3 py-2.5 text-sm"
          />
        </div>
      </div>

      <div ref={turnstileRef} />

      {error ? (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-lg px-5 py-3 text-base font-semibold text-white transition-opacity disabled:opacity-60"
        style={{ backgroundColor: brandColor }}
      >
        {submitting ? "Submitting RSVP..." : "Confirm RSVP"}
      </button>
    </form>
  );
}
