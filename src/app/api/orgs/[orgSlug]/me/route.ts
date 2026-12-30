import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requireSupporterOrMember } from "@/lib/auth/guards";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { normalizePhoneToE164 } from "@/lib/people/csv-import";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { SUPPORTER_PREFERRED_CONTACT_METHODS } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const SLICE_LIMIT = 50;

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function normalizedPortalTextArray(maxLen: number, label: string) {
  return z
    .array(z.string())
    .superRefine((values, ctx) => {
      const seen = new Set<string>();
      for (let i = 0; i < values.length; i += 1) {
        const cleaned = values[i]!.trim().toLowerCase();
        if (cleaned.length < 1 || cleaned.length > 40) {
          ctx.addIssue({
            code: "custom",
            path: [i],
            message: `Each ${label} entry must be between 1 and 40 characters.`,
          });
          return;
        }
        seen.add(cleaned);
      }
      if (seen.size > maxLen) {
        ctx.addIssue({
          code: "custom",
          message: `You can list at most ${maxLen} ${label} entries.`,
        });
      }
    })
    .transform((values) => {
      const result: string[] = [];
      const seen = new Set<string>();
      for (const v of values) {
        const cleaned = v.trim().toLowerCase();
        if (cleaned && !seen.has(cleaned)) {
          seen.add(cleaned);
          result.push(cleaned);
        }
      }
      return result;
    });
}

const portalProfilePatchSchema = z
  .object({
    first_name: z
      .string({ message: "First name must be text." })
      .trim()
      .min(1, "First name is required.")
      .max(80, "First name must be 80 characters or fewer.")
      .optional(),
    last_name: z
      .string({ message: "Last name must be text." })
      .trim()
      .min(1, "Last name is required.")
      .max(80, "Last name must be 80 characters or fewer.")
      .optional(),
    phone: z
      .union([z.string(), z.null()])
      .optional()
      .transform((val, ctx) => {
        if (val === undefined) return undefined;
        const normalized = normalizePhoneToE164(val);
        if (!normalized.ok) {
          ctx.addIssue({
            code: "custom",
            message:
              "Enter a valid phone number (for example, (202) 555-0123 or +12025550123), or leave it blank.",
          });
          return z.NEVER;
        }
        return normalized.value;
      }),
    preferred_language: z
      .union([z.string(), z.null()])
      .optional()
      .transform((val) => {
        if (val === undefined) return undefined;
        if (val === null) return null;
        const trimmed = val.trim();
        return trimmed === "" ? null : trimmed;
      })
      .refine((val) => val === undefined || val === null || val.length <= 32, {
        message: "Preferred language must be 32 characters or fewer.",
      }),
    availability: normalizedPortalTextArray(14, "availability").optional(),
    interests: normalizedPortalTextArray(20, "interests").optional(),
    preferred_contact_method: z
      .enum(SUPPORTER_PREFERRED_CONTACT_METHODS, {
        message: "Please choose a valid preferred contact method.",
      })
      .nullable()
      .optional(),
    reminders_opt_out: z.boolean().optional(),
    broadcast_opt_out: z.boolean().optional(),
  })
  .strict()
  .refine(
    (obj) => Object.values(obj).some((val) => val !== undefined),
    { message: "No profile changes were provided." },
  );

/**
 * Supporter self-portal API.
 * Strictly allowlisted projection — NEVER returns people.notes,
 * unsubscribe_token_hash, unsubscribe_key_version, sms_consent, bad_email,
 * bad_phone, do_not_contact, do_not_call, staff_only activities, or
 * supporter_activities.notes.
 */
export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireSupporterOrMember(request, { orgSlug });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  const orgInfo = {
    id: guard.org.id,
    name: guard.org.name,
    slug: guard.org.slug,
    brand_color: guard.org.brand_color,
    logo_url: guard.org.logo_url,
    external_donate_url: guard.org.external_donate_url,
    timezone: guard.org.timezone,
    status: guard.org.status,
  };

  if (!guard.personAccount) {
    return guard.applyCookies(
      NextResponse.json(
        { linked: false, org: orgInfo },
        { status: 200, headers: NO_STORE },
      ),
    );
  }

  const personId = guard.personAccount.personId;
  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const orgToday = formatOrgLocalDate(now, guard.org.timezone);
  const admin = createSupabaseAdminClient();

  const [
    profileRes,
    attendedCountRes,
    confirmedForUpcomingRes,
    visibleActivitiesCountRes,
    rsvpsSliceRes,
    activitiesSliceRes,
  ] = await Promise.all([
    admin
      .from("people")
      .select(
        "id, first_name, last_name, email, phone, preferred_language, availability, interests, preferred_contact_method, reminders_opt_out, broadcast_opt_out, referral_code, created_at",
      )
      .eq("id", personId)
      .eq("org_id", guard.org.id)
      .maybeSingle(),
    admin
      .from("rsvps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .eq("status", "attended"),
    admin
      .from("rsvps")
      .select(
        "id, status, shift_id, event_id, created_at, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
      )
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .eq("status", "confirmed"),
    admin
      .from("supporter_activities")
      .select("id", { count: "exact", head: true })
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .eq("visibility", "supporter_visible")
      .in("status", ["planned", "completed"]),
    admin
      .from("rsvps")
      .select(
        "id, status, shift_id, event_id, created_at, shifts!inner(id, starts_at, ends_at, status, events!inner(id, title, event_type, location_type, status))",
      )
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(SLICE_LIMIT),
    admin
      .from("supporter_activities")
      .select(
        "id, activity_type, status, occurred_on, title, amount_cents, created_at",
      )
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .eq("visibility", "supporter_visible")
      .order("occurred_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(SLICE_LIMIT),
  ]);

  if (
    profileRes.error ||
    attendedCountRes.error ||
    confirmedForUpcomingRes.error ||
    visibleActivitiesCountRes.error ||
    rsvpsSliceRes.error ||
    activitiesSliceRes.error
  ) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load supporter portal" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  if (!profileRes.data) {
    return guard.applyCookies(
      NextResponse.json(
        { linked: false, org: orgInfo },
        { status: 200, headers: NO_STORE },
      ),
    );
  }

  const confirmedRows = (confirmedForUpcomingRes.data ?? []).map((row) => {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    const event = Array.isArray(shift.events) ? shift.events[0]! : shift.events;
    return { row, shift, event };
  });

  // Impact KPI keeps org-local today check for backward compatibility
  let upcomingShifts = 0;
  for (const item of confirmedRows) {
    if (
      item.shift.status === "active" &&
      formatOrgLocalDate(item.shift.starts_at, guard.org.timezone) >= orgToday
    ) {
      upcomingShifts += 1;
    }
  }

  // Self-service upcoming RSVPs strictly require published event + active future shift (starts_at > now)
  const selfServiceUpcoming = confirmedRows
    .filter(
      (item) =>
        item.event.status === "published" &&
        item.shift.status === "active" &&
        Date.parse(item.shift.starts_at) > nowMs,
    )
    .sort((a, b) => a.shift.starts_at.localeCompare(b.shift.starts_at));

  const personActiveShiftIds = new Set(
    (rsvpsSliceRes.data ?? [])
      .filter((r) => r.status !== "cancelled")
      .map((r) => r.shift_id),
  );
  for (const item of confirmedRows) {
    personActiveShiftIds.add(item.row.shift_id);
  }

  const upcomingEventIds = [
    ...new Set(selfServiceUpcoming.map((item) => item.row.event_id)),
  ];

  const siblingShiftsByEvent = new Map<
    string,
    Array<{
      id: string;
      starts_at: string;
      ends_at: string;
      capacity: number | null;
      active_rsvp_count: number;
      is_full: boolean;
    }>
  >();

  if (upcomingEventIds.length > 0) {
    const { data: siblingShifts, error: sibErr } = await admin
      .from("shifts")
      .select("id, event_id, starts_at, ends_at, capacity, status")
      .eq("org_id", guard.org.id)
      .in("event_id", upcomingEventIds)
      .eq("status", "active")
      .gt("starts_at", nowIso)
      .order("starts_at", { ascending: true });

    if (sibErr) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Failed to load available shifts" },
          { status: 500, headers: NO_STORE },
        ),
      );
    }

    const shiftList = siblingShifts ?? [];
    const shiftIds = shiftList.map((s) => s.id);
    const activeCountByShift = new Map<string, number>();

    if (shiftIds.length > 0) {
      const { data: activeRsvps } = await admin
        .from("rsvps")
        .select("shift_id")
        .eq("org_id", guard.org.id)
        .in("shift_id", shiftIds)
        .in("status", ["confirmed", "attended", "no_show"]);

      for (const ar of activeRsvps ?? []) {
        activeCountByShift.set(
          ar.shift_id,
          (activeCountByShift.get(ar.shift_id) ?? 0) + 1,
        );
      }
    }

    for (const s of shiftList) {
      const activeCount = activeCountByShift.get(s.id) ?? 0;
      const isFull = s.capacity !== null && activeCount >= s.capacity;
      const list = siblingShiftsByEvent.get(s.event_id) ?? [];
      list.push({
        id: s.id,
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        capacity: s.capacity,
        active_rsvp_count: activeCount,
        is_full: isFull,
      });
      siblingShiftsByEvent.set(s.event_id, list);
    }
  }

  // Privacy-safe aggregate recruited_count (zero peer PII returned to /me).
  const [refPeopleRes, refRsvpsRes] = await Promise.all([
    admin
      .from("people")
      .select("id")
      .eq("org_id", guard.org.id)
      .eq("referrer_person_id", personId)
      .neq("id", personId),
    admin
      .from("rsvps")
      .select("person_id")
      .eq("org_id", guard.org.id)
      .eq("referrer_person_id", personId)
      .neq("person_id", personId),
  ]);
  const recruitedIds = new Set<string>();
  for (const r of refPeopleRes.data ?? []) recruitedIds.add(r.id);
  for (const r of refRsvpsRes.data ?? []) recruitedIds.add(r.person_id);

  const baseUrl = getServerEnv().APP_BASE_URL.replace(/\/+$/, "");
  const slugEnc = encodeURIComponent(guard.org.slug);
  const referralCode = profileRes.data.referral_code ?? null;
  const shareKit = {
    referral_code: referralCode,
    hub_url: referralCode
      ? `${baseUrl}/${slugEnc}?ref=${encodeURIComponent(referralCode)}`
      : null,
    join_url: referralCode
      ? `${baseUrl}/${slugEnc}/join?ref=${encodeURIComponent(referralCode)}`
      : null,
    recruited_count: recruitedIds.size,
  };

  return guard.applyCookies(
    NextResponse.json(
      {
        linked: true,
        org: orgInfo,
        share_kit: shareKit,
        profile: {
          id: profileRes.data.id,
          first_name: profileRes.data.first_name,
          last_name: profileRes.data.last_name,
          email: profileRes.data.email,
          phone: profileRes.data.phone,
          preferred_language: profileRes.data.preferred_language,
          availability: profileRes.data.availability ?? [],
          interests: profileRes.data.interests ?? [],
          preferred_contact_method: profileRes.data.preferred_contact_method,
          reminders_opt_out: profileRes.data.reminders_opt_out,
          broadcast_opt_out: profileRes.data.broadcast_opt_out,
          created_at: profileRes.data.created_at,
        },
        impact: {
          attendedShifts: attendedCountRes.count ?? 0,
          upcomingShifts,
          totalActivities: visibleActivitiesCountRes.count ?? 0,
        },
        upcoming_rsvps: selfServiceUpcoming.map(({ row, shift, event }) => ({
          id: row.id,
          status: row.status,
          shift_id: row.shift_id,
          event_id: row.event_id,
          created_at: row.created_at,
          shift: {
            id: shift.id,
            starts_at: shift.starts_at,
            ends_at: shift.ends_at,
            status: shift.status,
          },
          event: {
            id: event.id,
            title: event.title,
            event_type: event.event_type,
            location_type: event.location_type,
            status: event.status,
          },
          available_shifts: (siblingShiftsByEvent.get(row.event_id) ?? []).filter(
            (s) => s.id !== row.shift_id && !personActiveShiftIds.has(s.id),
          ),
        })),
        rsvps: (rsvpsSliceRes.data ?? []).map((row) => {
          const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
          const event = Array.isArray(shift.events)
            ? shift.events[0]!
            : shift.events;
          return {
            id: row.id,
            status: row.status,
            shift_id: row.shift_id,
            event_id: row.event_id,
            created_at: row.created_at,
            shift: {
              id: shift.id,
              starts_at: shift.starts_at,
              ends_at: shift.ends_at,
              status: shift.status,
            },
            event: {
              id: event.id,
              title: event.title,
              event_type: event.event_type,
              location_type: event.location_type,
              status: event.status,
            },
          };
        }),
        activities: (activitiesSliceRes.data ?? []).map((act) => ({
          id: act.id,
          activity_type: act.activity_type,
          status: act.status,
          occurred_on: act.occurred_on,
          title: act.title,
          amount_cents: act.amount_cents,
          created_at: act.created_at,
        })),
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireSupporterOrMember(request, { orgSlug });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (guard.org.status !== "active") {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "This workspace is currently suspended and read-only.",
          code: "org_suspended",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  if (!guard.personAccount) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "No supporter profile is linked to your account in this workspace.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Please send a valid JSON request body.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = portalProfilePatchSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check your profile details and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const patchPayload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed.data)) {
    if (v !== undefined) {
      patchPayload[k] = v;
    }
  }

  const admin = createSupabaseAdminClient();
  const { data: profile, error } = await admin.rpc(
    "update_supporter_profile_from_portal",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_patch: patchPayload as unknown as Json,
    },
  );

  if (error || !profile) {
    logger.error("Portal profile update RPC error", {
      route: "PATCH /api/orgs/[orgSlug]/me",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    const status =
      error?.code === "42501"
        ? 403
        : error?.code === "P0002"
          ? 404
          : error?.code === "22023" || error?.code === "23514"
            ? 400
            : 500;
    const code =
      status === 403
        ? "forbidden"
        : status === 404
          ? "not_found"
          : status === 400
            ? "validation_error"
            : "server_error";
    const message =
      status === 403
        ? "You don't have permission to update this profile."
        : status === 404
          ? "Your supporter profile could not be found."
          : status === 400
            ? "Please check your profile details and try again."
            : "Something went wrong while saving your profile. Please try again.";

    return guard.applyCookies(
      NextResponse.json({ error: message, code }, { status, headers: NO_STORE }),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ profile }, { status: 200, headers: NO_STORE }),
  );
}
