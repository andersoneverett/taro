import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  computePostgresJsonbSha256,
  isBroadcastFinancialLive,
  mapBroadcastRpcError,
  updateBroadcastSchema,
} from "@/lib/email/broadcast";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; broadcastId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid broadcast ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: broadcast, error } = await admin
    .from("broadcast_emails")
    .select(
      "id, org_id, created_by_user_id, queued_by_user_id, title, subject, preview_text, body_markdown, cta_label, cta_url, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access, status, recipient_snapshot_count, sent_count, failed_count, suppressed_count, unknown_count, bounced_count, complained_count, queued_at, completed_at, cancelled_at, created_at, updated_at",
    )
    .eq("id", broadcastId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not load this broadcast. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  if (!broadcast) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Broadcast not found in this workspace.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  const isFinancial = await isBroadcastFinancialLive(admin, broadcast);
  if (isFinancial && !canAccessOrgFinancials(guard.auth, guard.org.id)) {
    const membership = guard.auth.memberships.find(
      (m) => m.org.id === guard.org.id,
    );
    const needsMfa = Boolean(
      membership?.role === "organizer" &&
        membership.canCallTime &&
        guard.auth.aal !== "aal2",
    );
    return guard.applyCookies(
      NextResponse.json(
        {
          error: needsMfa
            ? "Multi-factor authentication (TOTP) is required to view donor broadcasts."
            : "Call Time / donor access is required to view this broadcast.",
          code: needsMfa ? "mfa_required" : "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  let segmentHash: string | null = null;
  if (broadcast.audience_type === "segment" && broadcast.segment_id) {
    const { data: seg } = await admin
      .from("saved_segments")
      .select("filter_spec")
      .eq("id", broadcast.segment_id)
      .eq("org_id", guard.org.id)
      .maybeSingle();
    if (seg) {
      segmentHash = computePostgresJsonbSha256(seg.filter_spec);
    }
  }

  return guard.applyCookies(
    NextResponse.json(
      { broadcast, segment_hash: segmentHash },
      { status: 200, headers: NO_STORE },
    ),
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid broadcast ID.", code: "validation_error" },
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
        {
          error: "Please send a valid JSON request body.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = updateBroadcastSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please check the broadcast fields and try again.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: broadcast, error } = await admin.rpc("update_broadcast_email", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_broadcast_id: broadcastId,
    p_title: parsed.data.title,
    p_subject: parsed.data.subject,
    ...(parsed.data.preview_text !== null
      ? { p_preview_text: parsed.data.preview_text }
      : {}),
    p_body_markdown: parsed.data.body_markdown,
    ...(parsed.data.cta_label !== null
      ? { p_cta_label: parsed.data.cta_label }
      : {}),
    ...(parsed.data.cta_url !== null ? { p_cta_url: parsed.data.cta_url } : {}),
    p_audience_type: parsed.data.audience_type,
    ...(parsed.data.audience_type === "segment" && parsed.data.segment_id
      ? { p_segment_id: parsed.data.segment_id }
      : {}),
    ...(parsed.data.audience_type === "event_attendees" && parsed.data.event_id
      ? { p_event_id: parsed.data.event_id }
      : {}),
    ...(parsed.data.audience_type === "event_attendees" &&
    parsed.data.event_rsvp_scope
      ? { p_event_rsvp_scope: parsed.data.event_rsvp_scope }
      : {}),
  });

  if (error || !broadcast) {
    const mapped = mapBroadcastRpcError(
      error ?? {},
      "PATCH /api/orgs/[orgSlug]/broadcasts/[broadcastId]",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ broadcast }, { status: 200, headers: NO_STORE }),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, broadcastId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(broadcastId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid broadcast ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("delete_broadcast_email", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_broadcast_id: broadcastId,
  });

  if (error || !data) {
    const mapped = mapBroadcastRpcError(
      error ?? {},
      "DELETE /api/orgs/[orgSlug]/broadcasts/[broadcastId]",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(data, { status: 200, headers: NO_STORE }),
  );
}
