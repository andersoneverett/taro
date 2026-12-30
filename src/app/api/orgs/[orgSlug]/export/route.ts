import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const CHUNK_SIZE = 1000;

interface ExportTableSpec {
  name: string;
  select: string;
  orgFilterCol?: string;
}

// Strict allowlist of org-owned tables & columns.
// Intentionally EXCLUDES `event_manage_tokens`, `event_hosts.token_hash`,
// `people.unsubscribe_token_hash`, `people.unsubscribe_key_version`, and all secrets.
const EXPORT_TABLES: ReadonlyArray<ExportTableSpec> = [
  {
    name: "orgs",
    orgFilterCol: "id",
    select:
      "id, name, slug, org_type, team_size, brand_color, timezone, logo_url, external_donate_url, status, has_sample_data, paused_at, suspended_at, deleted_at, purge_after, created_at",
  },
  {
    name: "org_private_settings",
    select: "org_id, contact_email, paid_for_by, mailing_address, updated_at",
  },
  {
    name: "people",
    select:
      "id, org_id, first_name, last_name, email, phone, notes, reminders_opt_out, broadcast_opt_out, broadcast_opt_out_at, sms_consent, source_code, utm_source, utm_medium, utm_campaign, referrer_person_id, referral_code, ward_precinct, preferred_language, skills, availability, interests, owner_person_id, next_action_at, next_follow_up_at, next_follow_up_note, pipeline_stage, do_not_call, do_not_call_at, do_not_contact, do_not_contact_at, bad_email, bad_phone, preferred_contact_method, is_sample, created_at, updated_at",
  },
  {
    name: "person_external_ids",
    select: "id, org_id, person_id, system, external_id, created_at, updated_at",
  },
  {
    name: "supporter_tags",
    select: "id, org_id, name, slug, color, created_at",
  },
  {
    name: "person_tags",
    select: "org_id, person_id, tag_id, created_at",
  },
  {
    name: "saved_segments",
    select:
      "id, org_id, name, description, filter_spec, requires_financial_access, created_at, updated_at",
  },
  {
    name: "event_series",
    select:
      "id, org_id, title, recurrence_rule, monthly_rule, local_start_time, duration_minutes, occurrence_count, timezone, shift_template, status, created_at, updated_at",
  },
  {
    name: "events",
    select:
      "id, org_id, series_id, occurrence_index, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, hero_image_url, accessibility_flags, accessibility_note, event_tags, geo_lat, geo_lng, is_sample, created_at, updated_at",
  },
  {
    name: "shifts",
    select:
      "id, org_id, event_id, starts_at, ends_at, capacity, waitlist_enabled, status, sequence, created_at",
  },
  {
    name: "rsvps",
    select:
      "id, org_id, event_id, shift_id, person_id, status, source_code, utm_source, utm_medium, utm_campaign, referrer_person_id, created_at, updated_at",
  },
  {
    name: "shift_waitlist_entries",
    select:
      "id, org_id, event_id, shift_id, person_id, status, promoted_at, promoted_rsvp_id, created_at, updated_at",
  },
  {
    name: "event_hosts",
    // Strictly omits token_hash & key_version!
    select:
      "id, org_id, event_id, person_id, expires_at, revoked_at, last_used_at, walkin_count, created_at",
  },
  {
    name: "supporter_activities",
    select:
      "id, org_id, person_id, activity_type, status, occurred_on, fulfilled_on, due_at, title, notes, amount_cents, visibility, created_at, updated_at",
  },
  {
    name: "call_scripts",
    select: "id, org_id, script_type, title, status, current_version_number, created_at, updated_at",
  },
  {
    name: "call_sessions",
    select:
      "id, org_id, session_type, title, script_id, source_segment_id, target_event_id, status, max_attempts, created_at, updated_at, closed_at",
  },
  {
    name: "call_results",
    select:
      "id, org_id, session_id, session_type, queue_item_id, person_id, disposition, notes, callback_at, pledge_amount_cents, rsvp_shift_id, created_at",
  },
  {
    name: "shift_debriefs",
    select:
      "id, org_id, event_id, shift_id, field_log_id, debrief_date, ward_precinct, turnout_vibe, issue_tags, issue_notes, turf_blockers, standout_volunteers, general_notes, created_at, updated_at",
  },
  {
    name: "field_log",
    select:
      "id, org_id, activity_date, activity_type, attempts, contacts, support_ids, volunteers_attended, event_id, shift_id, notes, logged_by, created_at, updated_at",
  },
  {
    name: "broadcast_emails",
    select:
      "id, org_id, title, subject, preview_text, body_markdown, cta_label, cta_url, audience_type, segment_id, event_id, event_rsvp_scope, status, queued_at, completed_at, sent_count, failed_count, suppressed_count, unknown_count, bounced_count, complained_count, created_at, updated_at",
  },
];

async function fetchAllChunks(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  spec: ExportTableSpec,
  orgId: string,
): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  const filterCol = spec.orgFilterCol ?? "org_id";
  let offset = 0;

  while (true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (admin.from as any)(spec.name)
      .select(spec.select)
      .eq(filterCol, orgId)
      .range(offset, offset + CHUNK_SIZE - 1);

    // Tightening #5: Fail entire export on ANY chunk error (never return partial data).
    if (error) {
      throw new Error(`chunk_failed:${spec.name}:${error.code ?? "unknown"}`);
    }

    const batch = (data ?? []) as Array<Record<string, unknown>>;
    rows.push(...batch);
    if (batch.length < CHUNK_SIZE) {
      break;
    }
    offset += CHUNK_SIZE;
  }

  return rows;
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
  const dataByTable: Record<string, Array<Record<string, unknown>>> = {};
  const manifestCounts: Record<string, number> = {};

  try {
    for (const spec of EXPORT_TABLES) {
      const tableRows = await fetchAllChunks(admin, spec, guard.org.id);
      dataByTable[spec.name] = tableRows;
      manifestCounts[spec.name] = tableRows.length;
    }
  } catch (err) {
    logger.error("Workspace export failed mid-snapshot", {
      route: "GET /api/orgs/[orgSlug]/export",
      org_id: guard.org.id,
      reason: err instanceof Error ? err.message : "unknown",
    });
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Workspace export failed to read all records. No partial file was returned — please try again.",
          code: "export_incomplete",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "workspace.exported",
    targetType: "org",
    targetId: guard.org.id,
    metadata: {
      tables_count: Object.keys(manifestCounts).length,
      total_rows: Object.values(manifestCounts).reduce((a, b) => a + b, 0),
    },
  });

  const payload = {
    manifest: {
      org_id: guard.org.id,
      org_slug: guard.org.slug,
      exported_at: new Date().toISOString(),
      excluded_tables: ["event_manage_tokens"],
      excluded_secret_columns: [
        "event_hosts.token_hash",
        "event_hosts.key_version",
        "people.unsubscribe_token_hash",
        "people.unsubscribe_key_version",
      ],
      tables: manifestCounts,
    },
    data: dataByTable,
  };

  return guard.applyCookies(
    new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        ...NO_STORE,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${guard.org.slug}-workspace-export.json"`,
      },
    }),
  );
}
