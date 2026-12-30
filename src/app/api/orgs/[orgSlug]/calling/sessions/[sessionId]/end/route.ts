import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  requireOrgFinancialAccess,
  requireOrgRole,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { mapCallingRpcError } from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; sessionId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid sessionId");

const endSessionSchema = z
  .object({
    status: z.enum(["completed", "paused"]).optional().default("completed"),
  })
  .strict();

/**
 * Tightening #3: Uses requireOrgRole so Platform Admin & read-only View As sessions
 * are cleanly blocked with 403.
 */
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
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  if (!uuidSchema.safeParse(sessionId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid calling session ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let body: unknown = {};
  try {
    const raw = await request.text();
    if (raw.trim().length > 0) {
      body = JSON.parse(raw);
    }
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = endSessionSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Choose whether to pause or complete this calling session.", code: "validation_error" },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: sessionRow } = await admin
    .from("call_sessions")
    .select("id, session_type")
    .eq("id", sessionId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!sessionRow) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Calling session not found.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (sessionRow.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      finGuard.response.headers.set("Cache-Control", "no-store");
      return finGuard.response;
    }
  }

  const { data: recap, error } = await admin.rpc("end_calling_session", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_session_id: sessionRow.id,
    p_status: parsed.data.status,
  });

  if (error || !recap) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ recap }, { status: 200, headers: NO_STORE }),
  );
}
