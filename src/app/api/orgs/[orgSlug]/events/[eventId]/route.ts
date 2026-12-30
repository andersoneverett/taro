import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole, writeAuditLog } from "@/lib/auth/guards";
import { renderSanitizedMarkdown } from "@/lib/markdown";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  patchEventSchema,
  validateEventLocationState,
  type EventLocationType,
} from "@/lib/validation/event";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data: event, error } = await admin
    .from("events")
    .select(
      "id, org_id, created_by, series_id, occurrence_index, series_detached_at, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, hero_image_url, accessibility_flags, accessibility_note, event_tags, created_at, updated_at, event_private_details(join_url), shifts(id, event_id, org_id, starts_at, ends_at, capacity, waitlist_enabled, status, sequence, created_at)",
    )
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (error || !event) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  const priv = Array.isArray(event.event_private_details)
    ? event.event_private_details[0]
    : event.event_private_details;
  const sortedShifts = [...(event.shifts ?? [])].sort(
    (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at),
  );
  const descriptionHtml = await renderSanitizedMarkdown(event.description);

  return guard.applyCookies(
    NextResponse.json(
      {
        event: {
          id: event.id,
          org_id: event.org_id,
          created_by: event.created_by,
          series_id: event.series_id,
          occurrence_index: event.occurrence_index,
          series_detached_at: event.series_detached_at,
          title: event.title,
          description: event.description,
          description_html: descriptionHtml,
          event_type: event.event_type,
          location_type: event.location_type,
          address_text: event.address_text,
          address_public: event.address_public,
          join_url: priv?.join_url ?? null,
          visibility: event.visibility,
          status: event.status,
          host_name: event.host_name,
          hero_image_url: event.hero_image_url ?? null,
          accessibility_flags: event.accessibility_flags ?? [],
          accessibility_note: event.accessibility_note ?? null,
          event_tags: event.event_tags ?? [],
          created_at: event.created_at,
          updated_at: event.updated_at,
          shifts: sortedShifts,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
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

  const parsed = patchEventSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid event update",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing } = await admin
    .from("events")
    .select(
      "id, org_id, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, accessibility_flags, accessibility_note, event_tags, event_private_details(join_url)",
    )
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!existing) {
    return guard.applyCookies(
      NextResponse.json({ error: "Event not found" }, { status: 404 }),
    );
  }

  if (existing.status === "cancelled") {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Cancelled events cannot be edited", code: "event_cancelled" },
        { status: 409 },
      ),
    );
  }

  const existingPriv = Array.isArray(existing.event_private_details)
    ? existing.event_private_details[0]
    : existing.event_private_details;

  // Validate location matrix against the MERGED post-update state (Edge Case #1).
  const mergedLocationType = (parsed.data.location_type ??
    existing.location_type) as EventLocationType;
  const mergedAddressText =
    parsed.data.address_text !== undefined
      ? parsed.data.address_text
      : existing.address_text;
  const mergedJoinUrl =
    parsed.data.join_url !== undefined
      ? parsed.data.join_url
      : (existingPriv?.join_url ?? null);

  const locationIssues = validateEventLocationState({
    location_type: mergedLocationType,
    address_text: mergedAddressText,
    join_url: mergedJoinUrl,
  });
  if (locationIssues.length > 0) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: locationIssues[0]!.message,
          issues: locationIssues,
        },
        { status: 400 },
      ),
    );
  }

  if (parsed.data.status === "published" && existing.status !== "published") {
    const { count: activeShiftCount } = await admin
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("event_id", existing.id)
      .eq("org_id", guard.org.id)
      .eq("status", "active");

    if (!activeShiftCount || activeShiftCount < 1) {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Published events must have at least one active shift" },
          { status: 400 },
        ),
      );
    }
  }

  const { data: updated, error: updateError } = await admin
    .from("events")
    .update({
      title: parsed.data.title ?? existing.title,
      description:
        parsed.data.description !== undefined
          ? parsed.data.description
          : existing.description,
      event_type: parsed.data.event_type ?? existing.event_type,
      location_type: mergedLocationType,
      address_text: mergedAddressText,
      address_public:
        parsed.data.address_public !== undefined
          ? parsed.data.address_public
          : existing.address_public,
      visibility: parsed.data.visibility ?? existing.visibility,
      status: parsed.data.status ?? existing.status,
      host_name:
        parsed.data.host_name !== undefined
          ? parsed.data.host_name
          : existing.host_name,
      accessibility_flags:
        parsed.data.accessibility_flags !== undefined
          ? parsed.data.accessibility_flags
          : (existing.accessibility_flags ?? []),
      accessibility_note:
        parsed.data.accessibility_note !== undefined
          ? parsed.data.accessibility_note
          : existing.accessibility_note,
      event_tags:
        parsed.data.event_tags !== undefined
          ? parsed.data.event_tags
          : (existing.event_tags ?? []),
    })
    .eq("id", existing.id)
    .eq("org_id", guard.org.id)
    .select(
      "id, org_id, created_by, title, description, event_type, location_type, address_text, address_public, visibility, status, host_name, hero_image_url, accessibility_flags, accessibility_note, event_tags, created_at, updated_at",
    )
    .single();

  if (updateError || !updated) {
    return guard.applyCookies(
      NextResponse.json(
        { error: updateError?.message ?? "Failed to update event" },
        { status: 400 },
      ),
    );
  }

  if (parsed.data.join_url !== undefined) {
    if (mergedJoinUrl) {
      const { error: privError } = await admin
        .from("event_private_details")
        .upsert({
          event_id: existing.id,
          org_id: guard.org.id,
          join_url: mergedJoinUrl,
        });
      if (privError) {
        return guard.applyCookies(
          NextResponse.json(
            { error: privError.message ?? "Failed to update join URL" },
            { status: 400 },
          ),
        );
      }
    } else {
      await admin
        .from("event_private_details")
        .delete()
        .eq("event_id", existing.id)
        .eq("org_id", guard.org.id);
    }
  }

  await writeAuditLog({
    orgId: guard.org.id,
    actorUserId: guard.auth.userId,
    action: "event.updated",
    targetType: "event",
    targetId: existing.id,
    metadata: {
      updated_fields: Object.keys(parsed.data),
      status: updated.status,
    },
  });

  const descriptionHtml = await renderSanitizedMarkdown(updated.description);

  return guard.applyCookies(
    NextResponse.json(
      {
        event: {
          ...updated,
          join_url: mergedJoinUrl,
          description_html: descriptionHtml,
        },
      },
      { status: 200 },
    ),
  );
}
