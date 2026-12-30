import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { withPgClientOrFallback } from "@/lib/auth/operator-view-clock";

export const OPERATOR_VIEW_DURATION_MINUTES = 30;

export const ALLOWLISTED_VIEW_AS_READ_HANDLERS = new Set([
  "GET /app/[orgSlug]",
  "GET /app/[orgSlug]/people",
  "GET /app/[orgSlug]/people/[personId]",
  "GET /app/[orgSlug]/events",
  "GET /app/[orgSlug]/events/[eventId]",
  "GET /app/[orgSlug]/calling",
  "GET /app/[orgSlug]/broadcasts",
  "GET /app/[orgSlug]/broadcasts/[broadcastId]",
  "GET /api/orgs/[orgSlug]/people",
  "GET /api/orgs/[orgSlug]/people/follow-ups",
  "GET /api/orgs/[orgSlug]/events",
  "GET /api/orgs/[orgSlug]/events/[eventId]/hosts",
  "GET /api/orgs/[orgSlug]/broadcasts",
]);

export interface OperatorViewSessionRow {
  id: string;
  operator_user_id: string;
  target_org_id: string;
  target_user_id: string | null;
  reason: string;
  started_at: string;
  expires_at: string;
  ended_at: string | null;
}

export async function startOperatorViewSession(params: {
  operatorUserId: string;
  operatorAal: string | null;
  targetOrgId: string;
  targetUserId?: string | null;
  reason: string;
}): Promise<
  | { ok: true; session: OperatorViewSessionRow }
  | { ok: false; status: number; code: string; error: string }
> {
  if (params.operatorAal !== "aal2") {
    return {
      ok: false,
      status: 403,
      code: "mfa_required",
      error: "Multi-factor authentication (TOTP) is required.",
    };
  }

  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 3 || trimmedReason.length > 240) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Please provide a reason between 3 and 240 characters.",
    };
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id")
    .eq("id", params.targetOrgId)
    .maybeSingle();

  if (!org) {
    return {
      ok: false,
      status: 404,
      code: "not_found",
      error: "Workspace not found.",
    };
  }

  const nowIso = new Date().toISOString();
  const expiresAtIso = new Date(
    Date.now() + OPERATOR_VIEW_DURATION_MINUTES * 60_000,
  ).toISOString();

  // Close any prior active session for this operator (partial unique index allows only 1).
  await admin
    .from("operator_view_sessions")
    .update({ ended_at: nowIso })
    .eq("operator_user_id", params.operatorUserId)
    .is("ended_at", null);

  const { data: session, error } = await admin
    .from("operator_view_sessions")
    .insert({
      operator_user_id: params.operatorUserId,
      target_org_id: params.targetOrgId,
      target_user_id: params.targetUserId ?? null,
      reason: trimmedReason,
      started_at: nowIso,
      expires_at: expiresAtIso,
      ended_at: null,
    })
    .select(
      "id, operator_user_id, target_org_id, target_user_id, reason, started_at, expires_at, ended_at",
    )
    .single();

  if (error || !session) {
    return {
      ok: false,
      status: 500,
      code: "server_error",
      error: "Could not start operator view session.",
    };
  }

  await admin.from("audit_log").insert({
    org_id: params.targetOrgId,
    actor_user_id: params.operatorUserId,
    action: "operator.view_as_started",
    target_type: "operator_view_session",
    target_id: session.id,
    metadata: {
      reason_length: trimmedReason.length,
      has_target_user: Boolean(params.targetUserId),
      expires_at: session.expires_at,
    },
  });

  return { ok: true, session };
}

export async function endOperatorViewSession(params: {
  operatorUserId: string;
  sessionId?: string;
}): Promise<{ ok: true; ended_count: number }> {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  let query = admin
    .from("operator_view_sessions")
    .update({ ended_at: nowIso })
    .eq("operator_user_id", params.operatorUserId)
    .is("ended_at", null);

  if (params.sessionId) {
    query = query.eq("id", params.sessionId);
  }

  const { data: ended } = await query.select("id, target_org_id");
  const rows = ended ?? [];
  for (const row of rows) {
    await admin.from("audit_log").insert({
      org_id: row.target_org_id,
      actor_user_id: params.operatorUserId,
      action: "operator.view_as_ended",
      target_type: "operator_view_session",
      target_id: row.id,
      metadata: {},
    });
  }

  return { ok: true, ended_count: rows.length };
}

/**
 * Checks whether an operator currently has an active (DB clock_timestamp()-verified)
 * read-only "View as" session, failing closed on expiry.
 */
export async function validateOperatorViewSession(params: {
  operatorUserId: string;
  operatorAal: string | null;
  targetOrgId: string;
  isMutation: boolean;
  handlerName?: string;
}): Promise<
  | { ok: true; activeSession: OperatorViewSessionRow | null }
  | { ok: false; status: 403; code: string; error: string }
> {
  const admin = createSupabaseAdminClient();

  const active = await withPgClientOrFallback(params.operatorUserId);
  if (!active) {
    return { ok: true, activeSession: null };
  }

  // Re-verify platform admin & aal2 on every request (fail closed).
  const { data: pa } = await admin
    .from("platform_admins")
    .select("user_id")
    .eq("user_id", params.operatorUserId)
    .maybeSingle();

  if (!pa || params.operatorAal !== "aal2") {
    return {
      ok: false,
      status: 403,
      code: "view_as_forbidden",
      error: "Operator View As session is invalid or requires MFA.",
    };
  }

  if (active.target_org_id !== params.targetOrgId) {
    await admin.from("audit_log").insert({
      org_id: params.targetOrgId,
      actor_user_id: params.operatorUserId,
      action: "operator.view_as_blocked_cross_org",
      target_type: "operator_view_session",
      target_id: active.id,
      metadata: { handler: params.handlerName ?? "unknown" },
    });
    return {
      ok: false,
      status: 403,
      code: "view_as_wrong_org",
      error: "Operator View As session is locked to a different workspace.",
    };
  }

  const handlerAllowed =
    !params.isMutation &&
    (!params.handlerName ||
      ALLOWLISTED_VIEW_AS_READ_HANDLERS.has(params.handlerName));

  if (!handlerAllowed) {
    await admin.from("audit_log").insert({
      org_id: params.targetOrgId,
      actor_user_id: params.operatorUserId,
      action: "operator.view_as_blocked_mutation",
      target_type: "operator_view_session",
      target_id: active.id,
      metadata: { handler: params.handlerName ?? "mutation" },
    });
    return {
      ok: false,
      status: 403,
      code: "view_as_read_only",
      error: "Operator View As is strictly read-only. Mutations and exports are blocked.",
    };
  }

  return { ok: true, activeSession: active };
}
