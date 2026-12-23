import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgFinancialAccess,
  requireOrgRole,
} from "@/lib/auth/guards";
import { sanitizePhoneForTelHref } from "@/lib/phone";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { mapCallingRpcError } from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; sessionId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid sessionId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

interface ClaimedPersonShape {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  notes: string;
  ward_precinct: string | null;
  preferred_language: string | null;
  pipeline_stage: string | null;
  preferred_contact_method: string | null;
  do_not_call: boolean;
  do_not_contact: boolean;
  bad_phone: boolean;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, sessionId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(sessionId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid sessionId" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: session, error: loadErr } = await admin
    .from("call_sessions")
    .select("id, session_type, title, script_id, target_event_id, status")
    .eq("id", sessionId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (loadErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load call session", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!session) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call session not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (session.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  const { data: claimed, error: claimErr } = await admin.rpc(
    "claim_next_call_queue_item",
    {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_session_id: session.id,
    },
  );

  if (claimErr) {
    const mapped = mapCallingRpcError(claimErr);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const rawPayload = (claimed ?? {}) as {
    item?: Record<string, unknown> | null;
    person?: ClaimedPersonShape | null;
  };
  const externalDonateUrl =
    session.session_type === "call_time" ? guard.org.external_donate_url : null;

  if (!rawPayload.item || !rawPayload.person) {
    return guard.applyCookies(
      NextResponse.json(
        {
          item: null,
          person: null,
          script: null,
          recent_calls: [],
          recent_activities: [],
          target_event: null,
          available_shifts: [],
          external_donate_url: externalDonateUrl,
        },
        { status: 200, headers: NO_STORE },
      ),
    );
  }

  const rawPerson = rawPayload.person;
  const safePerson = {
    id: rawPerson.id,
    first_name: rawPerson.first_name,
    last_name: rawPerson.last_name,
    email: rawPerson.email,
    phone: rawPerson.phone,
    tel_href: sanitizePhoneForTelHref(rawPerson.phone),
    notes: rawPerson.notes,
    ward_precinct: rawPerson.ward_precinct,
    preferred_language: rawPerson.preferred_language,
    pipeline_stage: rawPerson.pipeline_stage,
    preferred_contact_method: rawPerson.preferred_contact_method,
    do_not_call: rawPerson.do_not_call,
    do_not_contact: rawPerson.do_not_contact,
    bad_phone: rawPerson.bad_phone,
  };

  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);

  let recentCallsQuery = admin
    .from("call_results")
    .select(
      "id, session_id, session_type, disposition, notes, callback_at, pledge_amount_cents, rsvp_shift_id, created_at",
    )
    .eq("org_id", guard.org.id)
    .eq("person_id", rawPerson.id)
    .order("created_at", { ascending: false })
    .limit(10);
  if (!canFinancial) {
    recentCallsQuery = recentCallsQuery.neq("session_type", "call_time");
  }

  let recentActivitiesQuery = admin
    .from("supporter_activities")
    .select(
      "id, activity_type, status, occurred_on, fulfilled_on, title, notes, amount_cents, visibility, created_at",
    )
    .eq("org_id", guard.org.id)
    .eq("person_id", rawPerson.id)
    .order("occurred_on", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(10);
  if (!canFinancial) {
    recentActivitiesQuery = recentActivitiesQuery.neq(
      "activity_type",
      "donation_pledge",
    );
  }

  const scriptPromise = session.script_id
    ? admin
        .from("call_scripts")
        .select(
          "id, org_id, script_type, title, status, current_version_number, updated_at",
        )
        .eq("id", session.script_id)
        .eq("org_id", guard.org.id)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });

  const loadShifts =
    session.session_type === "volunteer_recruitment" &&
    Boolean(session.target_event_id);

  const eventPromise = loadShifts
    ? admin
        .from("events")
        .select("id, title, status, event_type, location_type")
        .eq("id", session.target_event_id!)
        .eq("org_id", guard.org.id)
        .maybeSingle()
    : Promise.resolve({ data: null, error: null });

  const shiftsPromise = loadShifts
    ? admin
        .from("shifts")
        .select("id, starts_at, ends_at, capacity, status")
        .eq("event_id", session.target_event_id!)
        .eq("org_id", guard.org.id)
        .eq("status", "active")
        .gt("ends_at", new Date().toISOString())
        .order("starts_at", { ascending: true })
    : Promise.resolve({ data: [], error: null });

  const [
    recentCallsRes,
    recentActivitiesRes,
    scriptRes,
    eventRes,
    shiftsRes,
  ] = await Promise.all([
    recentCallsQuery,
    recentActivitiesQuery,
    scriptPromise,
    eventPromise,
    shiftsPromise,
  ]);

  let scriptPayload: Record<string, unknown> | null = null;
  if (scriptRes.data) {
    const { data: currentVersion } = await admin
      .from("call_script_versions")
      .select("id, version_number, body, created_at")
      .eq("script_id", scriptRes.data.id)
      .eq("org_id", guard.org.id)
      .eq("version_number", scriptRes.data.current_version_number)
      .maybeSingle();

    scriptPayload = {
      ...scriptRes.data,
      current_version: currentVersion ?? null,
    };
  }

  let availableShifts: Array<{
    id: string;
    starts_at: string;
    ends_at: string;
    capacity: number | null;
    taken_spots: number;
    remaining_spots: number | null;
    already_rsvped: boolean;
  }> = [];

  if (loadShifts && (shiftsRes.data ?? []).length > 0) {
    const shiftIds = (shiftsRes.data ?? []).map((s) => s.id);
    const { data: rsvpRows } = await admin
      .from("rsvps")
      .select("shift_id, person_id, status")
      .eq("org_id", guard.org.id)
      .eq("event_id", session.target_event_id!)
      .in("shift_id", shiftIds)
      .in("status", ["confirmed", "attended", "no_show"]);

    const takenByShift = new Map<string, number>();
    const alreadyByShift = new Set<string>();
    for (const r of rsvpRows ?? []) {
      takenByShift.set(r.shift_id, (takenByShift.get(r.shift_id) ?? 0) + 1);
      if (r.person_id === rawPerson.id) {
        alreadyByShift.add(r.shift_id);
      }
    }

    availableShifts = (shiftsRes.data ?? []).map((s) => {
      const taken = takenByShift.get(s.id) ?? 0;
      return {
        id: s.id,
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        capacity: s.capacity,
        taken_spots: taken,
        remaining_spots:
          s.capacity === null ? null : Math.max(0, s.capacity - taken),
        already_rsvped: alreadyByShift.has(s.id),
      };
    });
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        item: rawPayload.item,
        person: safePerson,
        script: scriptPayload,
        recent_calls: recentCallsRes.data ?? [],
        recent_activities: recentActivitiesRes.data ?? [],
        target_event: eventRes.data ?? null,
        available_shifts: availableShifts,
        external_donate_url: externalDonateUrl,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
