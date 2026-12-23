import { NextResponse, type NextRequest } from "next/server";
import {
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { winPlanSettingsSchema } from "@/lib/validation/win-plan";
import { loadWinPlanDashboardData } from "@/lib/win-plan-data";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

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
    return guard.response;
  }

  try {
    const data = await loadWinPlanDashboardData(
      guard.org.id,
      guard.auth.userId,
    );
    return guard.applyCookies(
      NextResponse.json(data, { status: 200, headers: NO_STORE }),
    );
  } catch (err) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Failed to load Win Plan",
        },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
}

export async function PUT(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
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
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = winPlanSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid Win Plan settings",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const s = parsed.data;
  const admin = createSupabaseAdminClient();
  const { error: rpcError } = await admin.rpc("upsert_win_plan_settings", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_election_date: s.electionDate,
    p_campaign_start_date: s.campaignStartDate as string,
    p_registered_voters: s.registeredVoters,
    p_expected_turnout_pct: s.expectedTurnoutPct,
    p_win_threshold_pct: s.winThresholdPct,
    p_baseline_support_pct: s.baselineSupportPct,
    p_target_contact_rate: s.targetContactRate,
    p_target_support_id_rate: s.targetSupportIdRate,
    p_target_contacts_per_shift: s.targetContactsPerShift,
    p_support_id_buffer: s.supportIdBuffer,
  });

  if (rpcError) {
    const status =
      rpcError.code === "42501"
        ? 403
        : rpcError.code === "P0002"
          ? 404
          : rpcError.message.includes("org_suspended:")
            ? 403
            : 422;
    return guard.applyCookies(
      NextResponse.json(
        { error: rpcError.message },
        { status, headers: NO_STORE },
      ),
    );
  }

  const updated = await loadWinPlanDashboardData(
    guard.org.id,
    guard.auth.userId,
  );
  return guard.applyCookies(
    NextResponse.json(updated, { status: 200, headers: NO_STORE }),
  );
}
