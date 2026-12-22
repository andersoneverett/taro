import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { walkInSchema } from "@/lib/validation/checkin";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string; shiftId: string }>;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId, shiftId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = walkInSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid walk-in details",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      ),
    );
  }

  const env = getServerEnv();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const personId = randomUUID();
  const unsubToken = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets: env.tokenSecrets,
  });

  const admin = createSupabaseAdminClient();
  const { data: rows, error } = await admin.rpc("record_walk_in", {
    p_org_id: guard.org.id,
    p_event_id: eventId,
    p_shift_id: shiftId,
    p_person_id: personId,
    p_unsub_hash: unsubToken.tokenHash,
    p_unsub_key_ver: keyVersion,
    p_person_input: {
      first_name: parsed.data.first_name,
      last_name: parsed.data.last_name,
      email: parsed.data.email,
      phone: parsed.data.phone,
    },
  });

  if (error) {
    const status =
      error.code === "P0002"
        ? 404
        : error.code === "23514"
          ? 409
          : 400;
    return guard.applyCookies(
      NextResponse.json({ error: error.message }, { status }),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ rsvp: rows?.[0] ?? null }, { status: 201 }),
  );
}
