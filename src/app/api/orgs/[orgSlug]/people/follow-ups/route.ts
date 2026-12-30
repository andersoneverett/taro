import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRoleOrPlatformAdmin } from "@/lib/auth/guards";
import { formatOrgLocalDate } from "@/lib/crm/supporter-data";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { followUpsQuerySchema } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function getOrgDayBoundsUtc(orgTimezone: string): {
  startOfTodayIso: string;
  endOfTodayIso: string;
} {
  const now = new Date();
  const orgTodayStr = formatOrgLocalDate(now, orgTimezone);
  const [y, m, d] = orgTodayStr.split("-").map(Number);

  // Determine current UTC offset for orgTimezone by comparing formatted local timestamp to UTC.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: orgTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  const offsetMs = asUtc - now.getTime();
  const startUtcMs = Date.UTC(y!, m! - 1, d!, 0, 0, 0) - offsetMs;
  const endUtcMs = Date.UTC(y!, m! - 1, d! + 1, 0, 0, 0) - offsetMs;
  return {
    startOfTodayIso: new Date(startUtcMs).toISOString(),
    endOfTodayIso: new Date(endUtcMs).toISOString(),
  };
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  const sp = request.nextUrl.searchParams;
  const parsed = followUpsQuerySchema.safeParse({
    bucket: sp.get("bucket") ?? undefined,
    owner: sp.get("owner") ?? undefined,
  });
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid follow-up query parameters.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const { bucket, owner } = parsed.data;
  const isPlatformAdminViewer =
    guard.auth.isPlatformAdmin &&
    !guard.auth.memberships.some((m) => m.org.id === guard.org.id);

  const admin = createSupabaseAdminClient();
  let query = admin
    .from("people")
    .select(
      "id, first_name, last_name, email, phone, owner_person_id, next_follow_up_at, next_follow_up_note, preferred_contact_method, do_not_contact, do_not_call",
    )
    .eq("org_id", guard.org.id)
    .not("next_follow_up_at", "is", null)
    .order("next_follow_up_at", { ascending: true })
    .limit(200);

  if (owner === "unassigned") {
    query = query.is("owner_person_id", null);
  } else if (owner === "me") {
    const { data: pa } = await admin
      .from("person_accounts")
      .select("person_id")
      .eq("org_id", guard.org.id)
      .eq("user_id", guard.auth.userId)
      .maybeSingle();

    if (!pa?.person_id) {
      return guard.applyCookies(
        NextResponse.json(
          { follow_ups: [], bucket, owner },
          { status: 200, headers: NO_STORE },
        ),
      );
    }
    query = query.eq("owner_person_id", pa.person_id);
  }

  const { startOfTodayIso, endOfTodayIso } = getOrgDayBoundsUtc(
    guard.org.timezone,
  );
  if (bucket === "overdue") {
    query = query.lt("next_follow_up_at", startOfTodayIso);
  } else if (bucket === "today") {
    query = query
      .gte("next_follow_up_at", startOfTodayIso)
      .lt("next_follow_up_at", endOfTodayIso);
  } else if (bucket === "upcoming") {
    query = query.gte("next_follow_up_at", endOfTodayIso);
  }

  const { data, error } = await query;
  if (error) {
    logger.error("Failed to fetch follow-ups queue", {
      route: "GET /api/orgs/[orgSlug]/people/follow-ups",
      pg_code: error.code,
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Unable to load follow-ups right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const followUps = (data ?? []).map((row) => ({
    ...row,
    next_follow_up_note: isPlatformAdminViewer ? null : row.next_follow_up_note,
  }));

  return guard.applyCookies(
    NextResponse.json(
      { follow_ups: followUps, bucket, owner },
      { status: 200, headers: NO_STORE },
    ),
  );
}
