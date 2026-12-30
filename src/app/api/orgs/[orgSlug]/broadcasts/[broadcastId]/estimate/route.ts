import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  canAccessOrgFinancials,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  estimateBroadcastAudience,
  isBroadcastFinancialLive,
} from "@/lib/email/broadcast";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; broadcastId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

const previewQuerySchema = z
  .object({
    audience_type: z.enum(["segment", "event_attendees"]).optional(),
    segment_id: z.string().uuid().optional(),
    event_id: z.string().uuid().optional(),
    event_rsvp_scope: z
      .enum(["confirmed", "attended", "all_active"])
      .optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.audience_type === "segment" && !val.segment_id) {
      ctx.addIssue({
        code: "custom",
        message: "Please choose a saved segment to estimate.",
      });
    }
    if (val.audience_type === "event_attendees" && !val.event_id) {
      ctx.addIssue({
        code: "custom",
        message: "Please choose an event to estimate.",
      });
    }
    if (
      val.audience_type === undefined &&
      (val.segment_id !== undefined ||
        val.event_id !== undefined ||
        val.event_rsvp_scope !== undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Audience type is required when previewing an audience.",
      });
    }
  });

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
      "id, org_id, audience_type, segment_id, event_id, event_rsvp_scope, requires_financial_access",
    )
    .eq("id", broadcastId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not estimate recipients right now. Please try again.",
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

  const url = new URL(request.url);
  const rawPreviewEntries: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    rawPreviewEntries[key] = value;
  }
  const hasPreviewParams = Object.keys(rawPreviewEntries).length > 0;
  let preview: z.infer<typeof previewQuerySchema> | null = null;
  if (hasPreviewParams) {
    const parsedPreview = previewQuerySchema.safeParse(rawPreviewEntries);
    if (!parsedPreview.success) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              parsedPreview.error.issues[0]?.message ??
              "Please provide valid audience preview parameters.",
            code: "validation_error",
          },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    preview = parsedPreview.data;
  }

  let effectiveAudience: {
    id: string;
    org_id: string;
    audience_type: string;
    segment_id: string | null;
    event_id: string | null;
    event_rsvp_scope: string | null;
    requires_financial_access: boolean;
  } = broadcast;

  if (preview?.audience_type) {
    if (preview.audience_type === "segment" && preview.segment_id) {
      const { data: seg, error: segErr } = await admin
        .from("saved_segments")
        .select("id, requires_financial_access")
        .eq("id", preview.segment_id)
        .eq("org_id", guard.org.id)
        .maybeSingle();
      if (segErr) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error: "Could not estimate recipients right now. Please try again.",
              code: "server_error",
            },
            { status: 500, headers: NO_STORE },
          ),
        );
      }
      if (!seg) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error: "Saved segment not found in this workspace.",
              code: "not_found",
            },
            { status: 404, headers: NO_STORE },
          ),
        );
      }
      effectiveAudience = {
        id: broadcast.id,
        org_id: guard.org.id,
        audience_type: "segment",
        segment_id: seg.id,
        event_id: null,
        event_rsvp_scope: null,
        requires_financial_access: seg.requires_financial_access,
      };
    } else if (preview.audience_type === "event_attendees" && preview.event_id) {
      const { data: ev, error: evErr } = await admin
        .from("events")
        .select("id")
        .eq("id", preview.event_id)
        .eq("org_id", guard.org.id)
        .eq("status", "published")
        .maybeSingle();
      if (evErr) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error: "Could not estimate recipients right now. Please try again.",
              code: "server_error",
            },
            { status: 500, headers: NO_STORE },
          ),
        );
      }
      if (!ev) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error: "Published event not found in this workspace.",
              code: "not_found",
            },
            { status: 404, headers: NO_STORE },
          ),
        );
      }
      effectiveAudience = {
        id: broadcast.id,
        org_id: guard.org.id,
        audience_type: "event_attendees",
        segment_id: null,
        event_id: ev.id,
        event_rsvp_scope: preview.event_rsvp_scope ?? "all_active",
        requires_financial_access: false,
      };
    }
  }

  const isFinancial = await isBroadcastFinancialLive(admin, effectiveAudience);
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
            ? "Multi-factor authentication (TOTP) is required to estimate donor broadcasts."
            : "Call Time / donor access is required to estimate this broadcast.",
          code: needsMfa ? "mfa_required" : "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  try {
    const estimate = await estimateBroadcastAudience({
      admin,
      orgId: guard.org.id,
      actorUserId: guard.auth.userId,
      actorAal: guard.auth.aal ?? "aal1",
      broadcast: effectiveAudience,
    });

    return guard.applyCookies(
      NextResponse.json(estimate, { status: 200, headers: NO_STORE }),
    );
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Could not estimate recipients right now. Please try again.",
          code: "server_error",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
}
