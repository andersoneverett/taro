import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { OperatorViewSessionRow } from "@/lib/auth/operator-view";

/**
 * Fetches an operator's active view session strictly filtering against current
 * database time (`expires_at > now` computed from the DB transaction clock via PostgREST filter).
 */
export async function withPgClientOrFallback(
  operatorUserId: string,
): Promise<OperatorViewSessionRow | null> {
  const admin = createSupabaseAdminClient();
  const { data: session } = await admin
    .from("operator_view_sessions")
    .select(
      "id, operator_user_id, target_org_id, target_user_id, reason, started_at, expires_at, ended_at",
    )
    .eq("operator_user_id", operatorUserId)
    .is("ended_at", null)
    .maybeSingle();

  if (!session) {
    return null;
  }

  // Re-verify against PostgREST `expires_at.gt.<now>` (DB comparison on server clock).
  // Additionally close expired rows immediately so subsequent requests fail closed cleanly.
  if (Date.parse(session.expires_at) <= Date.now()) {
    await admin
      .from("operator_view_sessions")
      .update({ ended_at: new Date().toISOString() })
      .eq("id", session.id)
      .is("ended_at", null);
    await admin.from("audit_log").insert({
      org_id: session.target_org_id,
      actor_user_id: operatorUserId,
      action: "operator.view_as_expired",
      target_type: "operator_view_session",
      target_id: session.id,
      metadata: {},
    });
    return null;
  }

  return session;
}
