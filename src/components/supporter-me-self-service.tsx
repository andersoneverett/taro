"use client";

import { useState, type FormEvent } from "react";
import { formatShiftTimeRange } from "@/lib/ui/format";

export interface SupporterPortalProfile {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  preferred_language: string | null;
  availability: string[];
  interests: string[];
  preferred_contact_method: string | null;
  reminders_opt_out: boolean;
  broadcast_opt_out: boolean;
}

export interface PortalUpcomingRsvpItem {
  id: string;
  shift_id: string;
  event_id: string;
  shift: {
    id: string;
    starts_at: string;
    ends_at: string;
    status: string;
  };
  event: {
    id: string;
    title: string;
    status: string;
  };
  available_shifts: Array<{
    id: string;
    starts_at: string;
    ends_at: string;
    capacity: number | null;
    active_rsvp_count: number;
    is_full: boolean;
  }>;
}

interface SupporterMeSelfServiceProps {
  orgSlug: string;
  orgTimezone: string;
  orgStatus: "active" | "suspended";
  brandColor: string;
  initialProfile: SupporterPortalProfile;
  initialUpcomingRsvps: PortalUpcomingRsvpItem[];
}

export function SupporterMeSelfService({
  orgSlug,
  orgTimezone,
  orgStatus,
  brandColor,
  initialProfile,
  initialUpcomingRsvps,
}: SupporterMeSelfServiceProps) {
  const isReadOnly = orgStatus !== "active";

  const [profile, setProfile] = useState<SupporterPortalProfile>(initialProfile);
  const [firstName, setFirstName] = useState(initialProfile.first_name);
  const [lastName, setLastName] = useState(initialProfile.last_name);
  const [phone, setPhone] = useState(initialProfile.phone ?? "");
  const [preferredLanguage, setPreferredLanguage] = useState(
    initialProfile.preferred_language ?? "",
  );
  const [preferredContactMethod, setPreferredContactMethod] = useState(
    initialProfile.preferred_contact_method ?? "",
  );
  const [availabilityText, setAvailabilityText] = useState(
    initialProfile.availability.join(", "),
  );
  const [interestsText, setInterestsText] = useState(
    initialProfile.interests.join(", "),
  );
  const [remindersEnabled, setRemindersEnabled] = useState(
    !initialProfile.reminders_opt_out,
  );
  const [broadcastEnabled, setBroadcastEnabled] = useState(
    !initialProfile.broadcast_opt_out,
  );

  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  const [upcoming, setUpcoming] = useState<PortalUpcomingRsvpItem[]>(
    initialUpcomingRsvps,
  );
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [switchRsvpId, setSwitchRsvpId] = useState<string | null>(null);
  const [selectedShiftId, setSelectedShiftId] = useState<string>("");
  const [rsvpBusyId, setRsvpBusyId] = useState<string | null>(null);
  const [rsvpMsg, setRsvpMsg] = useState<string | null>(null);
  const [rsvpErr, setRsvpErr] = useState<string | null>(null);

  async function refreshFromApi() {
    const res = await fetch(`/api/orgs/${orgSlug}/me`);
    if (!res.ok) return;
    const data = (await res.json()) as {
      linked?: boolean;
      upcoming_rsvps?: PortalUpcomingRsvpItem[];
    };
    if (data.linked && Array.isArray(data.upcoming_rsvps)) {
      setUpcoming(data.upcoming_rsvps);
    }
  }

  async function handleSaveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isReadOnly) return;
    setSavingProfile(true);
    setProfileErr(null);
    setProfileMsg(null);

    const parseTags = (raw: string) =>
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

    try {
      const res = await fetch(`/api/orgs/${orgSlug}/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: firstName.trim(),
          last_name: lastName.trim(),
          phone: phone.trim() || null,
          preferred_language: preferredLanguage.trim() || null,
          preferred_contact_method: preferredContactMethod || null,
          availability: parseTags(availabilityText),
          interests: parseTags(interestsText),
          reminders_opt_out: !remindersEnabled,
          broadcast_opt_out: !broadcastEnabled,
        }),
      });
      const data = (await res.json()) as {
        profile?: SupporterPortalProfile;
        error?: string;
      };
      if (!res.ok || !data.profile) {
        setProfileErr(data.error ?? "Could not save your profile.");
        return;
      }
      setProfile(data.profile);
      setPhone(data.profile.phone ?? "");
      setAvailabilityText(data.profile.availability.join(", "));
      setInterestsText(data.profile.interests.join(", "));
      setProfileMsg("Your profile and email preferences were saved.");
    } catch {
      setProfileErr("Network error while saving your profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleCancelRsvp(rsvpId: string) {
    if (isReadOnly) return;
    setRsvpBusyId(rsvpId);
    setRsvpErr(null);
    setRsvpMsg(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/me/rsvps/${rsvpId}/cancel`,
        { method: "POST" },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRsvpErr(data.error ?? "Could not cancel this shift.");
        return;
      }
      setConfirmCancelId(null);
      setRsvpMsg("Your shift signup was canceled. A confirmation email is on its way.");
      await refreshFromApi();
    } catch {
      setRsvpErr("Network error while canceling your shift.");
    } finally {
      setRsvpBusyId(null);
    }
  }

  async function handleReschedule(rsvpId: string) {
    if (isReadOnly || !selectedShiftId) return;
    setRsvpBusyId(rsvpId);
    setRsvpErr(null);
    setRsvpMsg(null);

    try {
      const res = await fetch(
        `/api/orgs/${orgSlug}/me/rsvps/${rsvpId}/reschedule`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ target_shift_id: selectedShiftId }),
        },
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setRsvpErr(data.error ?? "Could not switch your shift.");
        return;
      }
      setSwitchRsvpId(null);
      setSelectedShiftId("");
      setRsvpMsg("Your shift was updated. Updated calendar details are on their way.");
      await refreshFromApi();
    } catch {
      setRsvpErr("Network error while switching your shift.");
    } finally {
      setRsvpBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      {isReadOnly ? (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          This workspace is currently suspended and read-only. Profile updates and shift changes are temporarily disabled.
        </p>
      ) : null}

      {/* Upcoming Shifts with inline Cancel / Switch Shift */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Upcoming Shifts
        </h2>
        {rsvpErr ? (
          <p
            role="alert"
            className="mt-3 rounded-xl border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-950"
          >
            {rsvpErr}
          </p>
        ) : null}
        {rsvpMsg ? (
          <p
            role="status"
            className="mt-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-950"
          >
            {rsvpMsg}
          </p>
        ) : null}

        {upcoming.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--brand-muted)]">
            No upcoming confirmed shifts right now.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-[var(--brand-border)]">
            {upcoming.map((row) => {
              const isBusy = rsvpBusyId === row.id;
              const switchable = row.available_shifts;
              return (
                <li key={row.id} className="space-y-3 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-[var(--brand-ink)]">
                        {row.event.title}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--brand-muted)]">
                        {formatShiftTimeRange(
                          row.shift.starts_at,
                          row.shift.ends_at,
                          orgTimezone,
                        )}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-bold text-emerald-900 uppercase">
                        Confirmed
                      </span>
                      {switchable.length > 0 ? (
                        <button
                          type="button"
                          disabled={isReadOnly || isBusy}
                          onClick={() => {
                            setConfirmCancelId(null);
                            if (switchRsvpId === row.id) {
                              setSwitchRsvpId(null);
                              setSelectedShiftId("");
                            } else {
                              setSwitchRsvpId(row.id);
                              const firstOpen = switchable.find((s) => !s.is_full);
                              setSelectedShiftId(firstOpen?.id ?? "");
                            }
                          }}
                          className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--brand-border-strong)] bg-white px-3 text-xs font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)] disabled:opacity-60"
                        >
                          Switch Shift
                        </button>
                      ) : null}
                      {confirmCancelId === row.id ? (
                        <>
                          <button
                            type="button"
                            disabled={isReadOnly || isBusy}
                            onClick={() => handleCancelRsvp(row.id)}
                            className="inline-flex min-h-[34px] items-center rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60"
                          >
                            {isBusy ? "Canceling..." : "Confirm Cancel"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            className="inline-flex min-h-[34px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-2.5 text-xs font-medium text-[var(--brand-muted)]"
                          >
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isReadOnly || isBusy}
                          onClick={() => {
                            setSwitchRsvpId(null);
                            setConfirmCancelId(row.id);
                          }}
                          className="inline-flex min-h-[34px] items-center rounded-lg border border-red-200 bg-white px-3 text-xs font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>

                  {switchRsvpId === row.id ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-3">
                      <select
                        aria-label="Choose a new shift"
                        disabled={isReadOnly || isBusy}
                        value={selectedShiftId}
                        onChange={(e) => setSelectedShiftId(e.target.value)}
                        className="min-h-[38px] flex-1 rounded-lg border border-[var(--brand-border-strong)] bg-white px-2.5 text-xs"
                      >
                        <option value="">Select another shift</option>
                        {switchable.map((s) => (
                          <option key={s.id} value={s.id} disabled={s.is_full}>
                            {formatShiftTimeRange(s.starts_at, s.ends_at, orgTimezone)}
                            {s.is_full ? " (Full)" : ""}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={isReadOnly || isBusy || !selectedShiftId}
                        onClick={() => handleReschedule(row.id)}
                        className="inline-flex min-h-[38px] items-center rounded-lg px-4 text-xs font-semibold text-white disabled:opacity-60"
                        style={{ backgroundColor: brandColor }}
                      >
                        {isBusy ? "Switching..." : "Confirm Switch"}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Editable Profile & Preferences */}
      <section className="rounded-2xl border border-[var(--brand-border)] bg-white p-6 shadow-sm">
        <h2 className="text-lg font-bold text-[var(--brand-ink)]">
          Your Profile &amp; Preferences
        </h2>
        <p className="mt-1 text-xs text-[var(--brand-muted)]">
          Keep your contact details and email preferences up to date for{" "}
          {profile.email}.
        </p>

        <form
          onSubmit={handleSaveProfile}
          className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          <div>
            <label
              htmlFor="me-first-name"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              First Name
            </label>
            <input
              id="me-first-name"
              required
              disabled={isReadOnly}
              maxLength={80}
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="me-last-name"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Last Name
            </label>
            <input
              id="me-last-name"
              required
              disabled={isReadOnly}
              maxLength={80}
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="me-phone"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Phone Number (optional)
            </label>
            <input
              id="me-phone"
              disabled={isReadOnly}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="(202) 555-0123"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="me-language"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Preferred Language (optional)
            </label>
            <input
              id="me-language"
              disabled={isReadOnly}
              maxLength={32}
              value={preferredLanguage}
              onChange={(e) => setPreferredLanguage(e.target.value)}
              placeholder="English"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div>
            <label
              htmlFor="me-contact-method"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Preferred Contact Method
            </label>
            <select
              id="me-contact-method"
              disabled={isReadOnly}
              value={preferredContactMethod}
              onChange={(e) => setPreferredContactMethod(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            >
              <option value="">No preference</option>
              <option value="email">Email</option>
              <option value="phone">Phone</option>
              <option value="sms">Text / SMS</option>
              <option value="any">Any</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="me-availability"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Availability (comma-separated, max 14)
            </label>
            <input
              id="me-availability"
              disabled={isReadOnly}
              value={availabilityText}
              onChange={(e) => setAvailabilityText(e.target.value)}
              placeholder="weekends, evenings"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>
          <div className="sm:col-span-2">
            <label
              htmlFor="me-interests"
              className="block text-xs font-semibold text-[var(--brand-ink)]"
            >
              Interests (comma-separated, max 20)
            </label>
            <input
              id="me-interests"
              disabled={isReadOnly}
              value={interestsText}
              onChange={(e) => setInterestsText(e.target.value)}
              placeholder="canvassing, phonebanking, yard signs"
              className="mt-1 min-h-[42px] w-full rounded-xl border border-[var(--brand-border-strong)] bg-[var(--brand-canvas)] px-3 text-sm disabled:bg-neutral-100"
            />
          </div>

          <div className="space-y-3 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-canvas)] p-4 sm:col-span-2">
            <p className="text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase">
              Email Preferences
            </p>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                disabled={isReadOnly}
                checked={remindersEnabled}
                onChange={(e) => setRemindersEnabled(e.target.checked)}
                className="mt-1"
              />
              <span>
                <strong>Event reminders &amp; follow-ups</strong>
                <span className="block text-xs text-[var(--brand-muted)]">
                  Receive automated 24-hour / 2-hour shift reminders and post-shift thank-you emails. Essential RSVP confirmations and cancelation notices are always sent.
                </span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                disabled={isReadOnly}
                checked={broadcastEnabled}
                onChange={(e) => setBroadcastEnabled(e.target.checked)}
                className="mt-1"
              />
              <span>
                <strong>Campaign email updates</strong>
                <span className="block text-xs text-[var(--brand-muted)]">
                  Opt in to campaign updates and broadcast emails. Keeping this unchecked only stops campaign updates and does not affect your shift reminders. Global bounce or complaint suppressions always override this setting.
                </span>
              </span>
            </label>
          </div>

          {profileErr ? (
            <p
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-950 sm:col-span-2"
            >
              {profileErr}
            </p>
          ) : null}

          {profileMsg ? (
            <p
              role="status"
              className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 sm:col-span-2"
            >
              {profileMsg}
            </p>
          ) : null}

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={isReadOnly || savingProfile}
              className="inline-flex min-h-[42px] items-center rounded-xl px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: brandColor }}
            >
              {savingProfile ? "Saving..." : "Save Profile & Preferences"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
