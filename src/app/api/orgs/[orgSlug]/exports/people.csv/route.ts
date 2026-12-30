import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  writeAuditLog,
} from "@/lib/auth/guards";
import { buildCsvDownloadHeaders, serializeCsv } from "@/lib/csv";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { todayInTimeZone } from "@/lib/win-plan";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const MAX_EXPORT_ROWS = 10_000;
const PAGE_SIZE = 100;
const NO_STORE = { "Cache-Control": "no-store" };

const exportQuerySchema = z.object({
  segment_id: z.string().uuid("Invalid segment ID.").optional(),
  format: z.enum(["standard", "action_network"]).optional().default("standard"),
});

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  // Strictly org staff only — Platform Admin is flat-denied 403.
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    guard.response.headers.set("Cache-Control", "no-store");
    return guard.response;
  }

  const sp = request.nextUrl.searchParams;
  const parsed = exportQuerySchema.safeParse({
    segment_id: sp.get("segment_id") ?? undefined,
    format: sp.get("format") ?? undefined,
  });
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid export query parameters.",
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const { segment_id: segmentId, format } = parsed.data;
  const admin = createSupabaseAdminClient();
  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);

  if (segmentId) {
    const { data: segment } = await admin
      .from("saved_segments")
      .select("id, org_id, requires_financial_access, filter_spec")
      .eq("id", segmentId)
      .eq("org_id", guard.org.id)
      .maybeSingle();

    if (!segment) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Saved segment not found.", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }

    const filterSpec =
      segment.filter_spec &&
      typeof segment.filter_spec === "object" &&
      !Array.isArray(segment.filter_spec)
        ? (segment.filter_spec as Record<string, unknown>)
        : {};
    const isFinancial =
      segment.requires_financial_access ||
      filterSpec.activity_type === "donation_pledge";

    if (isFinancial && !canFinancial) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "Financial access with MFA enabled is required to export this segment.",
            code: "forbidden",
          },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
  }

  // Gather matching supporter rows via list_org_supporters (page_size capped at 100 per RPC call).
  const collected: Array<{
    person_id: string;
    first_name: string;
    last_name: string;
    email: string;
    phone: string | null;
    ward_precinct: string | null;
    preferred_language: string | null;
    source_code: string | null;
    pipeline_stage: string;
    engagement_stage: string;
    do_not_call: boolean;
    do_not_contact: boolean;
    bad_email: boolean;
    reminders_opt_out: boolean;
    next_follow_up_at: string | null;
    created_at: string;
    tag_ids: string[];
  }> = [];

  const actorAal = guard.auth.aal ?? "aal1";
  let page = 1;
  let totalCount = 0;

  while (true) {
    const { data: rows, error } = await admin.rpc("list_org_supporters", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: actorAal,
      p_page: page,
      p_page_size: PAGE_SIZE,
      ...(segmentId ? { p_segment_id: segmentId } : {}),
      // Include DNC on standard export so organizers see suppression flags; exclude strictly on action_network.
      p_include_dnc: format === "standard",
    });

    if (error) {
      logger.error("Export list_org_supporters RPC failed", {
        route: "GET /api/orgs/[orgSlug]/exports/people.csv",
        pg_code: error.code,
      });
      return guard.applyCookies(
        NextResponse.json(
          { error: "Unable to export supporters right now.", code: "server_error" },
          { status: error.code === "42501" ? 403 : 500, headers: NO_STORE },
        ),
      );
    }

    const batch = rows ?? [];
    if (page === 1) {
      totalCount = Number(batch[0]?.total_count ?? 0);
      if (totalCount > MAX_EXPORT_ROWS) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "Exports are limited to 10,000 supporters. Narrow your segment filter and try again.",
              code: "export_limit_exceeded",
            },
            { status: 400, headers: NO_STORE },
          ),
        );
      }
    }

    for (const r of batch) {
      collected.push({
        person_id: r.person_id,
        first_name: r.first_name,
        last_name: r.last_name,
        email: r.email,
        phone: r.phone,
        ward_precinct: r.ward_precinct,
        preferred_language: r.preferred_language,
        source_code: r.source_code,
        pipeline_stage: r.pipeline_stage,
        engagement_stage: r.engagement_stage,
        do_not_call: r.do_not_call,
        do_not_contact: r.do_not_contact,
        bad_email: r.bad_email,
        reminders_opt_out: r.reminders_opt_out,
        next_follow_up_at: r.next_follow_up_at,
        created_at: r.created_at,
        tag_ids: r.tag_ids ?? [],
      });
    }

    if (batch.length < PAGE_SIZE || collected.length >= totalCount) {
      break;
    }
    page += 1;
  }

  // Fetch broadcast_opt_out (and tag names for action_network) strictly scoped to org_id.
  const personIds = collected.map((r) => r.person_id);
  const broadcastOptOutByPerson = new Map<string, boolean>();
  const tagNameById = new Map<string, string>();

  if (personIds.length > 0) {
    const chunkSize = 500;
    for (let i = 0; i < personIds.length; i += chunkSize) {
      const chunk = personIds.slice(i, i + chunkSize);
      const { data: bRows } = await admin
        .from("people")
        .select("id, broadcast_opt_out")
        .eq("org_id", guard.org.id)
        .in("id", chunk);

      for (const b of bRows ?? []) {
        broadcastOptOutByPerson.set(b.id, b.broadcast_opt_out);
      }
    }
  }

  if (format === "action_network") {
    const { data: tags } = await admin
      .from("supporter_tags")
      .select("id, name")
      .eq("org_id", guard.org.id);

    for (const t of tags ?? []) {
      tagNameById.set(t.id, t.name);
    }
  }

  let csv: string;
  let exportedCount: number;

  if (format === "action_network") {
    // Exclude do_not_contact=true rows completely; preserve unsubscribed and bounced status fidelity.
    const anRows = collected.filter((r) => !r.do_not_contact);
    const headers = [
      "first_name",
      "last_name",
      "email",
      "phone_number",
      "zip_code_or_ward",
      "email_status",
      "source_code",
      "tags",
    ];
    const rows = anRows.map((r) => {
      const isBroadcastOptOut = broadcastOptOutByPerson.get(r.person_id) ?? false;
      const emailStatus = isBroadcastOptOut
        ? "unsubscribed"
        : r.bad_email
          ? "bounced"
          : "subscribed";
      const tagNames = r.tag_ids
        .map((id) => tagNameById.get(id))
        .filter((name): name is string => Boolean(name))
        .join(";");
      return [
        r.first_name,
        r.last_name,
        r.email,
        r.phone,
        r.ward_precinct,
        emailStatus,
        r.source_code,
        tagNames,
      ];
    });
    exportedCount = rows.length;
    csv = serializeCsv(headers, rows);
  } else {
    // Fixed non-financial column allowlist on standard exports.
    const headers = [
      "first_name",
      "last_name",
      "email",
      "phone",
      "ward_precinct",
      "preferred_language",
      "source_code",
      "pipeline_stage",
      "engagement_stage",
      "do_not_call",
      "do_not_contact",
      "reminders_opt_out",
      "broadcast_opt_out",
      "next_follow_up_at",
      "created_at",
    ];
    const rows = collected.map((r) => [
      r.first_name,
      r.last_name,
      r.email,
      r.phone,
      r.ward_precinct,
      r.preferred_language,
      r.source_code,
      r.pipeline_stage,
      r.engagement_stage,
      r.do_not_call,
      r.do_not_contact,
      r.reminders_opt_out,
      broadcastOptOutByPerson.get(r.person_id) ?? false,
      r.next_follow_up_at,
      r.created_at,
    ]);
    exportedCount = rows.length;
    csv = serializeCsv(headers, rows);
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "people.exported",
    targetType: "org",
    targetId: guard.org.id,
    metadata: {
      segment_id: segmentId ?? null,
      format,
      row_count: exportedCount,
    },
  });

  const dateStamp = todayInTimeZone(guard.org.timezone);
  const filename =
    format === "action_network"
      ? `${guard.org.slug}-action-network-${dateStamp}.csv`
      : `${guard.org.slug}-supporters-${dateStamp}.csv`;

  const response = new NextResponse(csv, {
    status: 200,
    headers: buildCsvDownloadHeaders(filename),
  });
  return guard.applyCookies(response);
}
