import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  createBroadcastSchema,
  mapBroadcastRpcError,
} from "@/lib/email/broadcast";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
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
    return withNoStore(guard.response);
  }

  const admin = createSupabaseAdminClient();
  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);

  const { data: rows, error } = await admin
    .from("broadcast_emails")
    .select(
      "id, org_id, created_by_user_id, queued_by_user_id, title, subject, preview_text, body_markdown, cta_label, cta_url, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access, status, recipient_snapshot_count, sent_count, failed_count, suppressed_count, unknown_count, bounced_count, complained_count, queued_at, completed_at, cancelled_at, created_at, updated_at",
    )
    .eq("org_id", guard.org.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not load broadcasts. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  let broadcasts = rows ?? [];

  if (!canFinancial && broadcasts.length > 0) {
    const segIds = [
      ...new Set(
        broadcasts
          .filter((b) => b.audience_type === "segment" && b.segment_id)
          .map((b) => b.segment_id as string),
      ),
    ];

    const liveFinancialSegIds = new Set<string>();
    const knownSegIds = new Set<string>();

    if (segIds.length > 0) {
      const { data: segRows } = await admin
        .from("saved_segments")
        .select("id, requires_financial_access, filter_spec")
        .eq("org_id", guard.org.id)
        .in("id", segIds);

      for (const seg of segRows ?? []) {
        knownSegIds.add(seg.id);
        const spec =
          seg.filter_spec &&
          typeof seg.filter_spec === "object" &&
          !Array.isArray(seg.filter_spec)
            ? (seg.filter_spec as Record<string, unknown>)
            : {};
        if (
          seg.requires_financial_access ||
          spec.activity_type === "donation_pledge"
        ) {
          liveFinancialSegIds.add(seg.id);
        }
      }
    }

    broadcasts = broadcasts.filter((b) => {
      if (b.requires_financial_access) return false;
      if (b.audience_type === "segment") {
        if (!b.segment_id) return false;
        // Fail closed if linked segment is missing or flipped financial
        if (!knownSegIds.has(b.segment_id)) return false;
        if (liveFinancialSegIds.has(b.segment_id)) return false;
      }
      return true;
    });
  }

  return guard.applyCookies(
    NextResponse.json({ broadcasts }, { status: 200, headers: NO_STORE }),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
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

  const parsed = createBroadcastSchema.safeParse(body);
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
  const { data: broadcast, error } = await admin.rpc("create_broadcast_email", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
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
      "POST /api/orgs/[orgSlug]/broadcasts",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json({ broadcast }, { status: 201, headers: NO_STORE }),
  );
}
