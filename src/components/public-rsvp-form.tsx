"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { formatShiftTimeRange, getContrastInk } from "@/lib/ui/format";

interface ShiftOption {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  taken_spots: number;
  waitlist_enabled?: boolean;
  has_waitlist?: boolean;
}

interface PublicRsvpFormProps {
  orgSlug: string;
  eventId: string;
  brandColor: string;
  orgTimezone: string;
  turnstileSiteKey: string;
  shifts: ShiftOption[];
  isDemo?: boolean;
}

export function isUsableTurnstileSiteKey(siteKey: string): boolean {
  const trimmed = siteKey.trim();
  if (!trimmed) {
    return false;
  }
  if (/^(replace[-_]with|local[-_]dev)/i.test(trimmed)) {
    return false;
  }
  return true;
}

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          action?: string;
          callback: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => boolean | void;
          "unsupported-callback"?: () => void;
        },
      ) => string;
      reset?: (widgetId: string) => void;
      remove?: (widgetId: string) => void;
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
  isDemo = false,
}: PublicRsvpFormProps) {
  const [selectedShiftIds, setSelectedShiftIds] = useState<string[]>([]);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [turnstileToken, setTurnstileToken] = useState("");
  const [turnstileUnavailable, setTurnstileUnavailable] = useState(
    () => !isUsableTurnstileSiteKey(turnstileSiteKey),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{
    waitlisted?: boolean;
    addressText: string | null;
    joinUrl: string | null;
  } | null>(null);
  const [renderedAtMs] = useState(() => Date.now());

  const turnstileRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const buttonInk = getContrastInk(brandColor);

  const hideBrokenTurnstile = useCallback(() => {
    if (widgetIdRef.current && window.turnstile?.remove) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {
        // Ignore widget cleanup failures.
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

  function isShiftWaitlistMode(shift: ShiftOption): boolean {
    const isFull =
      shift.capacity !== null && shift.taken_spots >= shift.capacity;
    return Boolean(
      shift.status === "active" &&
        shift.waitlist_enabled &&
        (isFull || shift.has_waitlist),
    );
  }

  const selectedShifts = shifts.filter((s) => selectedShiftIds.includes(s.id));
  const isWaitlistSubmission =
    selectedShifts.length === 1 && isShiftWaitlistMode(selectedShifts[0]!);

  function toggleShift(id: string) {
    const target = shifts.find((s) => s.id === id);
    if (!target) return;
    const wlMode = isShiftWaitlistMode(target);
    setSelectedShiftIds((prev) => {
      if (prev.includes(id)) {
        return prev.filter((item) => item !== id);
      }
      // Waitlist signups require selecting a single shift.
      if (wlMode) {
        return [id];
      }
      return [
        ...prev.filter((existingId) => {
          const existing = shifts.find((s) => s.id === existingId);
          return existing ? !isShiftWaitlistMode(existing) : false;
        }),
        id,
      ];
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isDemo) {
      return;
    }
    setError(null);
    if (selectedShiftIds.length === 0) {
      setError("Please select at least one shift.");
      return;
    }
    setSubmitting(true);

    try {
      const qs =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search)
          : null;
      const attrPayload: Record<string, string> = {};
      if (qs) {
        const ref = qs.get("ref")?.trim();
        const src = qs.get("src")?.trim();
        const utmSource = qs.get("utm_source")?.trim();
        const utmMedium = qs.get("utm_medium")?.trim();
        const utmCampaign = qs.get("utm_campaign")?.trim();
        if (ref) attrPayload.referral_code = ref;
        if (src) attrPayload.source_code = src;
        if (utmSource) attrPayload.utm_source = utmSource;
        if (utmMedium) attrPayload.utm_medium = utmMedium;
        if (utmCampaign) attrPayload.utm_campaign = utmCampaign;
      }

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
            join_waitlist: isWaitlistSubmission,
            turnstile_token: turnstileToken,
            ...attrPayload,
          }),
        },
      );
      const data = (await res.json()) as {
        error?: string;
        code?: string;
        waitlisted?: boolean;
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
        waitlisted: Boolean(data.waitlisted),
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
    const confirmedShifts = shifts.filter((s) =>
      selectedShiftIds.includes(s.id),
    );
    return (
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-accent)]/40 bg-white shadow-md">
        <div
          className="flex items-center gap-3 bg-[var(--brand-accent)] px-6 py-4 text-white"
        >
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/20 text-sm font-bold"
            aria-hidden="true"
          >
            ✓
          </span>
          <div>
            <p className="text-xs font-bold tracking-wider text-white/90 uppercase">
              {confirmation.waitlisted ? "Waitlist confirmed" : "You're on the list"}
            </p>
            <h2 className="text-lg font-bold">
              {confirmation.waitlisted ? "You're on the waitlist!" : "You're in!"}
            </h2>
          </div>
        </div>

        <div className="space-y-4 p-6">
          <p className="text-sm leading-relaxed text-[var(--brand-muted)]">
            {confirmation.waitlisted
              ? "We've saved your place in line and will email you right away if a spot opens up for this shift."
              : "A confirmation email with calendar invites and your private manage link is on its way. We'll remind you before your shift, and you can change or cancel anytime from that email."}
          </p>

          {confirmedShifts.length > 0 ? (
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4">
              <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
                Your Shift{confirmedShifts.length === 1 ? "" : "s"}
              </p>
              <ul className="mt-2 space-y-1.5 text-sm font-medium text-[var(--brand-ink)]">
                {confirmedShifts.map((shift) => (
                  <li key={shift.id}>
                    {formatShiftTimeRange(
                      shift.starts_at,
                      shift.ends_at,
                      orgTimezone,
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {confirmation.addressText ? (
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] p-4">
              <p className="text-xs font-bold tracking-wider text-[var(--brand-primary)] uppercase">
                Event Address
              </p>
              <p className="mt-1 text-sm font-semibold text-[var(--brand-ink)]">
                {confirmation.addressText}
              </p>
            </div>
          ) : null}

          {confirmation.joinUrl ? (
            <div className="rounded-xl border border-[var(--brand-border)] bg-[var(--brand-surface)] p-4">
              <p className="text-xs font-bold tracking-wider text-[var(--brand-primary)] uppercase">
                Virtual Join Link
              </p>
              <a
                href={confirmation.joinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-block break-all text-sm font-semibold text-[var(--brand-primary)] underline"
              >
                {confirmation.joinUrl}
              </a>
            </div>
          ) : null}

        </div>
      </section>
    );
  }

  const upcomingShifts = shifts.filter((shift) => {
    const endsAtMs = Date.parse(shift.ends_at);
    return Number.isFinite(endsAtMs) && endsAtMs > renderedAtMs;
  });

  if (upcomingShifts.length === 0) {
    return (
      <section className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-md">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          No upcoming shifts available
        </h2>
        <p className="mt-1 text-sm text-[var(--brand-muted)]">
          All scheduled shifts for this event have already ended. Check back
          soon for new dates.
        </p>
      </section>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="overflow-hidden rounded-2xl border border-[var(--brand-border)] bg-white shadow-md"
    >
      {/* Turnstile script loads ONLY on the public RSVP page (never on /m/ or /unsubscribe/) */}
      {!turnstileUnavailable ? (
        <Script
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          strategy="afterInteractive"
          onLoad={renderTurnstile}
          onError={hideBrokenTurnstile}
        />
      ) : null}

      <div className="border-b border-[var(--brand-border)] bg-[var(--brand-surface)] px-6 py-4">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Pick a shift
        </h2>
        <p className="text-xs text-[var(--brand-muted)]">
          No account needed — pick one or more shifts below. We&apos;ll remind
          you before your shift.
        </p>
      </div>

      <div className="space-y-5 p-6">
        {isDemo ? (
          <div
            role="status"
            className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950"
          >
            Demo — RSVPs are not saved
          </div>
        ) : null}
        <div>
          <p className="mb-2.5 text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
            Select your shifts
          </p>
          <div className="space-y-2.5">
            {upcomingShifts.map((shift) => {
              const cancelled = shift.status !== "active";
              const isFull =
                shift.capacity !== null && shift.taken_spots >= shift.capacity;
              const wlMode = isShiftWaitlistMode(shift);
              const disabled = cancelled || (isFull && !wlMode);
              const checked = selectedShiftIds.includes(shift.id);
              const remaining =
                shift.capacity !== null
                  ? Math.max(0, shift.capacity - shift.taken_spots)
                  : null;

              return (
                <label
                  key={shift.id}
                  className={`flex items-start gap-3 rounded-xl border p-4 transition-all ${
                    disabled
                      ? "cursor-not-allowed border-neutral-200 bg-neutral-50 opacity-70"
                      : checked
                        ? "cursor-pointer border-[var(--brand-primary)] bg-[var(--brand-surface)] shadow-sm"
                        : "cursor-pointer border-[var(--brand-border)] bg-white hover:border-[var(--brand-primary)]/50 hover:bg-[var(--brand-canvas)]"
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={checked}
                    onChange={() => toggleShift(shift.id)}
                    className="sr-only"
                  />
                  <span
                    className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs font-bold transition-colors ${
                      checked
                        ? "border-transparent text-white"
                        : disabled
                          ? "border-neutral-300 bg-neutral-200 text-transparent"
                          : "border-[var(--brand-border)] bg-white text-transparent"
                    }`}
                    style={
                      checked
                        ? { backgroundColor: brandColor, color: buttonInk }
                        : undefined
                    }
                    aria-hidden="true"
                  >
                    ✓
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[var(--brand-ink)]">
                      {formatShiftTimeRange(
                        shift.starts_at,
                        shift.ends_at,
                        orgTimezone,
                      )}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      {cancelled ? (
                        <span className="inline-flex rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-semibold text-neutral-700">
                          Canceled
                        </span>
                      ) : wlMode ? (
                        <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                          Waitlist available
                        </span>
                      ) : isFull ? (
                        <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-semibold text-red-800">
                          Shift full
                        </span>
                      ) : remaining !== null ? (
                        <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                          {remaining} spot{remaining === 1 ? "" : "s"} left
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
                          {shift.taken_spots} signed up
                        </span>
                      )}
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label
              htmlFor="rsvp-first-name"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              First name
            </label>
            <input
              id="rsvp-first-name"
              required
              autoComplete="given-name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
          </div>
          <div>
            <label
              htmlFor="rsvp-last-name"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Last name
            </label>
            <input
              id="rsvp-last-name"
              required
              autoComplete="family-name"
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="rsvp-email"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Email address
            </label>
            <input
              id="rsvp-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="rsvp-phone"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Phone <span className="font-normal text-[var(--brand-muted)]">(optional, e.g. +12025550123)</span>
            </label>
            <input
              id="rsvp-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+12025550123"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] px-3.5 text-sm text-[var(--brand-ink)] focus:border-[var(--brand-primary)] focus:bg-white focus:outline-none"
            />
          </div>
        </div>

        {!turnstileUnavailable ? <div ref={turnstileRef} /> : null}

        {error ? (
          <p
            role="alert"
            className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={submitting || isDemo}
          className="min-h-[48px] w-full rounded-full px-5 text-base font-semibold shadow-sm transition-opacity hover:opacity-92 disabled:cursor-not-allowed disabled:opacity-60"
          style={{ backgroundColor: brandColor, color: buttonInk }}
        >
          {isDemo
            ? "Demo — RSVPs are not saved"
            : submitting
              ? isWaitlistSubmission
                ? "Joining waitlist..."
                : "Saving your spot..."
              : isWaitlistSubmission
                ? "Join Waitlist"
                : selectedShiftIds.length > 0
                  ? `Count me in (${selectedShiftIds.length} shift${selectedShiftIds.length === 1 ? "" : "s"})`
                  : "Count me in"}
        </button>
      </div>
    </form>
  );
}
