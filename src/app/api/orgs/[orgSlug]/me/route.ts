import { NextResponse, type NextRequest } from "next/server";
import { requireSupporterOrMember } from "@/lib/auth/guards";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const SLICE_LIMIT = 50;

/**
 * Supporter self-portal API.
 * Strictly allowlisted projection — NEVER returns people.notes,
 * unsubscribe_token_hash, unsubscribe_key_version, sms_consent,
 * staff_only activities, or supporter_activities.notes.
 */
export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireSupporterOrMember(request, { orgSlug });
  if (!guard.ok) {
    return guard.response;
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
  const orgToday = formatOrgLocalDate(new Date(), guard.org.timezone);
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
      .select("id, first_name, last_name, email, reminders_opt_out, created_at")
      .eq("id", personId)
      .eq("org_id", guard.org.id)
      .maybeSingle(),
    // Full-history summary counts (never derived from the 50-row slice).
    admin
      .from("rsvps")
      .select("id", { count: "exact", head: true })
      .eq("org_id", guard.org.id)
      .eq("person_id", personId)
      .eq("status", "attended"),
    admin
      .from("rsvps")
      .select("shifts!inner(status, starts_at)")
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
    // Bounded 50-row slices.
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

  let upcomingShifts = 0;
  for (const row of confirmedForUpcomingRes.data ?? []) {
    const shift = Array.isArray(row.shifts) ? row.shifts[0]! : row.shifts;
    if (
      shift.status === "active" &&
      formatOrgLocalDate(shift.starts_at, guard.org.timezone) >= orgToday
    ) {
      upcomingShifts += 1;
    }
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        linked: true,
        org: orgInfo,
        profile: {
          id: profileRes.data.id,
          first_name: profileRes.data.first_name,
          last_name: profileRes.data.last_name,
          email: profileRes.data.email,
          reminders_opt_out: profileRes.data.reminders_opt_out,
          created_at: profileRes.data.created_at,
        },
        impact: {
          attendedShifts: attendedCountRes.count ?? 0,
          upcomingShifts,
          totalActivities: visibleActivitiesCountRes.count ?? 0,
        },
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
