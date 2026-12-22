import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  canAccessOrgFinancials,
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import {
  mapSupporterRpcError,
  sanitizeStaffPersonRow,
} from "@/lib/crm/supporter-data";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  createSupporterSchema,
  supporterDirectoryQuerySchema,
} from "@/lib/validation/supporters";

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

  const sp = request.nextUrl.searchParams;
  const parsed = supporterDirectoryQuerySchema.safeParse({
    search: sp.get("search"),
    type: sp.get("type") ?? undefined,
    lapsed_days: sp.get("lapsed_days") ?? undefined,
    page: sp.get("page") ?? undefined,
    page_size: sp.get("page_size") ?? undefined,
  });

  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid supporter query params",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const q = parsed.data;

  // Distinguish mfa_required (call_time organizer at aal1) from forbidden.
  if (
    q.type === "donation_pledge" &&
    !canAccessOrgFinancials(guard.auth, guard.org.id)
  ) {
    const membership = guard.auth.memberships.find(
      (m) => m.org.id === guard.org.id,
    );
    if (
      membership?.role === "organizer" &&
      membership.canCallTime &&
      guard.auth.aal !== "aal2"
    ) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "Multi-factor authentication (TOTP) is required for financial records",
            code: "mfa_required",
          },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "Call Time / donor access is required for financial records",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const actorAal = guard.auth.aal ?? "aal1";

  const [summaryRes, listRes] = await Promise.all([
    admin.rpc("get_org_supporter_summary", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: actorAal,
      p_lapsed_days: q.lapsed_days,
    }),
    admin.rpc("list_org_supporters", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: actorAal,
      p_search: q.search ?? undefined,
      p_type: q.type,
      p_lapsed_days: q.lapsed_days,
      p_page: q.page,
      p_page_size: q.page_size,
    }),
  ]);

  if (summaryRes.error) {
    const mapped = mapSupporterRpcError(summaryRes.error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }
  if (listRes.error) {
    const mapped = mapSupporterRpcError(listRes.error);
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const summary = summaryRes.data?.[0] ?? {
    total_supporters: 0,
    volunteers: 0,
    attended_volunteers: 0,
    yard_sign_hosts: 0,
    house_party_hosts: 0,
    endorsements: 0,
    pledged_donors: null,
    portal_activated: 0,
    lapsed_count: 0,
    lapsed_days: q.lapsed_days,
  };

  const rows = listRes.data ?? [];
  const totalCount = Number(rows[0]?.total_count ?? 0);
  const totalPages = totalCount === 0 ? 0 : Math.ceil(totalCount / q.page_size);

  const people = rows.map(({ total_count: _tc, ...rest }) => {
    void _tc;
    return rest;
  });

  return guard.applyCookies(
    NextResponse.json(
      {
        summary,
        people,
        pagination: {
          page: q.page,
          page_size: q.page_size,
          total_count: totalCount,
          total_pages: totalPages,
        },
      },
      { status: 200, headers: NO_STORE },
    ),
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

  const parsed = createSupporterSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid supporter input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const personId = randomUUID();
  const unsub = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
    rowId: personId,
    secrets: env.tokenSecrets,
  });

  const admin = createSupabaseAdminClient();
  const { data: created, error } = await admin.rpc("create_supporter_person", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_person_id: personId,
    p_first_name: parsed.data.first_name,
    p_last_name: parsed.data.last_name,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone as unknown as string,
    p_notes: parsed.data.notes,
    p_unsub_hash: unsub.tokenHash,
    p_unsub_key_ver: unsub.keyVersion,
  });

  if (error || !created) {
    const mapped = mapSupporterRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { person: sanitizeStaffPersonRow(created) },
      { status: 201, headers: NO_STORE },
    ),
  );
}
