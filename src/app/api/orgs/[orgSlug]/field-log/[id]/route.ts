import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { fieldLogUpdateSchema } from "@/lib/validation/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string; id: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid field log entry ID");

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, id } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(id).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid field log entry ID" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = fieldLogUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid field log update",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const d = parsed.data;
  const admin = createSupabaseAdminClient();
  const { data: entry, error: rpcError } = await admin.rpc(
    "update_field_log_entry",
    {
      p_org_id: guard.org.id,
      p_id: id,
      p_actor_user_id: guard.auth.userId,
      p_activity_date: d.activityDate,
      p_activity_type: d.activityType,
      p_volunteers_attended: d.volunteersAttended,
      p_attempts: d.attempts,
      p_contacts: d.contacts,
      p_support_ids: d.supportIds,
      p_notes: d.notes,
      p_event_id: d.eventId as string,
      p_shift_id: d.shiftId as string,
    },
  );

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : rpcError.code === "23503" ||
                rpcError.code === "23514" ||
                rpcError.message.includes("future_activity_date:")
              ? 422
              : 400;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message },
        { status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ entry }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, id } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(id).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid field log entry ID" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: result, error: rpcError } = await admin.rpc(
    "delete_field_log_entry",
    {
      p_org_id: guard.org.id,
      p_id: id,
      p_actor_user_id: guard.auth.userId,
    },
  );

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : 400;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message },
        { status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(result, { status: 200, headers: NO_STORE }),
  );
}
