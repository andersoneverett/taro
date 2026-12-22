import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; personId: string }>;
}

const uuidSchema = z.string().uuid("Invalid personId");

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, personId } = await context.params;
  // Admin (aal2) ONLY; blocked when org is suspended.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(personId).success) {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid personId" }, { status: 400 }),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("people")
    .select("id")
    .eq("id", personId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json({ error: "Person not found" }, { status: 404 }),
    );
  }

  const { count: rsvpCount } = await admin
    .from("rsvps")
    .select("id", { count: "exact", head: true })
    .eq("org_id", guard.org.id)
    .eq("person_id", personId);

  const { error } = await admin
    .from("people")
    .delete()
    .eq("id", personId)
    .eq("org_id", guard.org.id);

  if (error) {
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status: 500 }),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "person.deleted",
    targetType: "person",
    targetId: personId,
    metadata: {
      rsvp_count: rsvpCount ?? 0,
    },
  });

  return guard.applyCookies(
    NextResponse.json({ ok: true, deleted_person_id: personId }, { status: 200 }),
  );
}
