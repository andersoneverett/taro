import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const [{ data: people, error: peopleErr }, { data: rsvps, error: rsvpsErr }] =
    await Promise.all([
      admin
        .from("people")
        .select(
          "id, first_name, last_name, email, phone, reminders_opt_out, sms_consent, created_at",
        )
        .eq("org_id", guard.org.id)
        .order("last_name", { ascending: true })
        .order("first_name", { ascending: true }),
      admin
        .from("rsvps")
        .select("person_id, status")
        .eq("org_id", guard.org.id),
    ]);

  if (peopleErr || rsvpsErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: peopleErr?.message ?? rsvpsErr?.message ?? "Failed to load people" },
        { status: 500 },
      ),
    );
  }

  const counts = new Map<string, { total: number; attended: number }>();
  for (const row of rsvps ?? []) {
    const current = counts.get(row.person_id) ?? { total: 0, attended: 0 };
    if (row.status !== "cancelled") {
      current.total += 1;
    }
    if (row.status === "attended") {
      current.attended += 1;
    }
    counts.set(row.person_id, current);
  }

  const result = (people ?? []).map((person) => {
    const stat = counts.get(person.id) ?? { total: 0, attended: 0 };
    return {
      ...person,
      active_rsvp_count: stat.total,
      attended_count: stat.attended,
    };
  });

  return guard.applyCookies(
    NextResponse.json(
      { people: result },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
