import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { cache } from "react";
import { logger, scrubPii } from "@/lib/logger";
import type { Database, Json } from "@/lib/supabase/database.types";
import {
  createSupabaseAdminClient,
  createSupabaseRouteClient,
} from "@/lib/supabase/server";
import { sanitizeNextPath } from "@/lib/validation/org";

export type OrgRole = "admin" | "organizer";

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  brand_color: string;
  timezone: string;
  logo_url: string | null;
  external_donate_url: string | null;
  status: "active" | "suspended";
  suspended_at: string | null;
}

export interface MembershipWithOrg {
  membershipId: string;
  role: OrgRole;
  canCallTime: boolean;
  org: OrgSummary;
}

export interface PersonAccountWithOrg {
  personAccountId: string;
  personId: string;
  org: OrgSummary;
}

export interface AuthState {
  userId: string;
  email: string;
  aal: "aal1" | "aal2" | null;
  hasVerifiedTotp: boolean;
  verifiedTotpFactorIds: string[];
  isPlatformAdmin: boolean;
  memberships: MembershipWithOrg[];
  personAccounts: PersonAccountWithOrg[];
  requiresMfa: boolean;
}

const ORG_SUMMARY_SELECT =
  "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at" as const;

interface RawOrgSummaryRow {
  id: string;
  name: string;
  slug: string;
  brand_color: string;
  timezone: string;
  logo_url: string | null;
  external_donate_url: string | null;
  status: string;
  suspended_at: string | null;
}

function toOrgSummary(orgRecord: RawOrgSummaryRow): OrgSummary {
  return {
    id: orgRecord.id,
    name: orgRecord.name,
    slug: orgRecord.slug,
    brand_color: orgRecord.brand_color,
    timezone: orgRecord.timezone,
    logo_url: orgRecord.logo_url,
    external_donate_url: orgRecord.external_donate_url,
    status: orgRecord.status as "active" | "suspended",
    suspended_at: orgRecord.suspended_at,
  };
}

/**
 * Reuses the org already joined on auth.memberships / auth.personAccounts
 * before falling back to a DB query (needed e.g. for platform admins viewing
 * an org they are not a direct member of).
 */
async function resolveOrgSummaryBySlug(
  auth: AuthState,
  orgSlug: string,
): Promise<OrgSummary | null> {
  const normalized = orgSlug.trim().toLowerCase();
  const fromMembership = auth.memberships.find(
    (m) => m.org.slug === normalized,
  );
  if (fromMembership) {
    return fromMembership.org;
  }
  const fromPersonAccount = auth.personAccounts.find(
    (pa) => pa.org.slug === normalized,
  );
  if (fromPersonAccount) {
    return fromPersonAccount.org;
  }

  const admin = createSupabaseAdminClient();
  const { data: orgRow } = await admin
    .from("orgs")
    .select(ORG_SUMMARY_SELECT)
    .eq("slug", normalized)
    .maybeSingle();

  return orgRow ? toOrgSummary(orgRow) : null;
}

/**
 * Resolves the authenticated user's roles, memberships, and MFA state.
 * Wrapped in React cache() so RSC layout + page share one auth resolution per request.
 * Lazily calls listFactors() only when an aal1 user actually needs MFA (admin, platform_admin, or can_call_time).
 */
export const resolveAuthState = cache(
  async (supabase: SupabaseClient<Database>): Promise<AuthState | null> => {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return null;
    }

    const admin = createSupabaseAdminClient();

    const [
      { data: aalData },
      { data: platformRow },
      { data: membershipRows },
      { data: personAccountRows },
    ] = await Promise.all([
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      admin
        .from("platform_admins")
        .select("user_id")
        .eq("user_id", user.id)
        .maybeSingle(),
      admin
        .from("memberships")
        .select(`id, role, can_call_time, orgs!inner(${ORG_SUMMARY_SELECT})`)
        .eq("user_id", user.id),
      admin
        .from("person_accounts")
        .select(`id, person_id, orgs!inner(${ORG_SUMMARY_SELECT})`)
        .eq("user_id", user.id),
    ]);

    const currentLevel = aalData?.currentLevel;
    const aal: "aal1" | "aal2" | null =
      currentLevel === "aal2" ? "aal2" : currentLevel === "aal1" ? "aal1" : null;

    const isPlatformAdmin = Boolean(platformRow);

    const memberships: MembershipWithOrg[] = (membershipRows ?? []).map((row) => {
      const orgRecord = Array.isArray(row.orgs) ? row.orgs[0]! : row.orgs;
      return {
        membershipId: row.id,
        role: row.role as OrgRole,
        canCallTime: Boolean(row.can_call_time),
        org: toOrgSummary(orgRecord),
      };
    });

    const personAccounts: PersonAccountWithOrg[] = (personAccountRows ?? []).map(
      (row) => {
        const orgRecord = Array.isArray(row.orgs) ? row.orgs[0]! : row.orgs;
        return {
          personAccountId: row.id,
          personId: row.person_id,
          org: toOrgSummary(orgRecord),
        };
      },
    );

    // Per-org financial MFA is enforced on financial surfaces, NOT globally for organizers.
    const requiresMfa =
      isPlatformAdmin || memberships.some((m) => m.role === "admin");
    const mayRequireMfaStepUp =
      requiresMfa || memberships.some((m) => m.canCallTime);

    // Only list MFA factors when the session is not already at aal2 AND the user may require MFA.
    let verifiedTotpFactorIds: string[] = [];
    let hasVerifiedTotp = aal === "aal2";
    if (aal !== "aal2" && mayRequireMfaStepUp) {
      const { data: factorsData } = await supabase.auth.mfa.listFactors();
      verifiedTotpFactorIds = (factorsData?.totp ?? [])
        .filter((factor) => factor.status === "verified")
        .map((factor) => factor.id);
      hasVerifiedTotp = verifiedTotpFactorIds.length > 0;
    }

    return {
      userId: user.id,
      email: user.email ?? "",
      aal,
      hasVerifiedTotp,
      verifiedTotpFactorIds,
      isPlatformAdmin,
      memberships,
      personAccounts,
      requiresMfa,
    };
  },
);

export function mfaRedirectPath(
  state: AuthState,
  requestedNext?: string | null,
): string {
  const safeNext = sanitizeNextPath(
    requestedNext,
    state.isPlatformAdmin && state.memberships.length === 0 ? "/admin" : "/app",
  );
  const base = state.hasVerifiedTotp ? "/mfa/verify" : "/mfa/setup";
  return `${base}?next=${encodeURIComponent(safeNext)}`;
}

export function postLoginDestination(
  state: AuthState,
  requestedNext?: string | null,
): string {
  if (state.requiresMfa && state.aal !== "aal2") {
    return mfaRedirectPath(state, requestedNext);
  }

  const sanitized = sanitizeNextPath(requestedNext, "");
  if (
    sanitized &&
    !sanitized.startsWith("/login") &&
    !sanitized.startsWith("/auth/") &&
    !sanitized.startsWith("/mfa/")
  ) {
    return sanitized;
  }

  if (state.isPlatformAdmin && state.memberships.length === 0) {
    return "/admin";
  }
  if (state.memberships.length === 1) {
    return `/app/${state.memberships[0]!.org.slug}`;
  }
  if (state.memberships.length === 0 && !state.isPlatformAdmin) {
    const activeAccounts = state.personAccounts.filter(
      (pa) => pa.org.status === "active",
    );
    if (activeAccounts.length === 1) {
      return `/app/${activeAccounts[0]!.org.slug}/me`;
    }
  }
  return "/app";
}

export function canAccessOrgFinancials(auth: AuthState, orgId: string): boolean {
  if (auth.aal !== "aal2") {
    return false;
  }
  if (auth.isPlatformAdmin) {
    return true;
  }
  const membership = auth.memberships.find((m) => m.org.id === orgId);
  if (!membership) {
    return false;
  }
  return (
    membership.role === "admin" ||
    (membership.role === "organizer" && membership.canCallTime === true)
  );
}

export async function requireOrgFinancialAccess(
  request: NextRequest,
  options: {
    orgSlug: string;
    requireActiveOrg: boolean;
    allowPlatformAdmin?: boolean;
  },
): Promise<OrgOrPlatformAdminGuardResult> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Authentication required", code: "unauthenticated" },
          { status: 401 },
        ),
      ),
    };
  }

  const org = await resolveOrgSummaryBySlug(auth, options.orgSlug);
  if (!org) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization not found", code: "not_found" },
          { status: 404 },
        ),
      ),
    };
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  let resolvedRole: OrgRole | "platform_admin";

  if (membership) {
    if (membership.role === "admin") {
      if (auth.aal !== "aal2") {
        return {
          ok: false,
          response: applyCookies(
            NextResponse.json(
              {
                error: "Multi-factor authentication (TOTP) is required for financial records",
                code: "mfa_required",
              },
              { status: 403 },
            ),
          ),
        };
      }
      resolvedRole = "admin";
    } else if (membership.canCallTime) {
      if (auth.aal !== "aal2") {
        return {
          ok: false,
          response: applyCookies(
            NextResponse.json(
              {
                error: "Multi-factor authentication (TOTP) is required for financial records",
                code: "mfa_required",
              },
              { status: 403 },
            ),
          ),
        };
      }
      resolvedRole = "organizer";
    } else if (options.allowPlatformAdmin && auth.isPlatformAdmin) {
      if (auth.aal !== "aal2") {
        return {
          ok: false,
          response: applyCookies(
            NextResponse.json(
              {
                error: "Multi-factor authentication (TOTP) is required for operator actions",
                code: "mfa_required",
              },
              { status: 403 },
            ),
          ),
        };
      }
      resolvedRole = "platform_admin";
    } else {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            {
              error: "Call Time / donor access is required for financial records",
              code: "forbidden",
            },
            { status: 403 },
          ),
        ),
      };
    }
  } else if (options.allowPlatformAdmin && auth.isPlatformAdmin) {
    if (auth.aal !== "aal2") {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            {
              error: "Multi-factor authentication (TOTP) is required for operator actions",
              code: "mfa_required",
            },
            { status: 403 },
          ),
        ),
      };
    }
    resolvedRole = "platform_admin";
  } else {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization membership required", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  if (options.requireActiveOrg && org.status !== "active") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Organization is suspended and currently read-only",
            code: "org_suspended",
          },
          { status: 403 },
        ),
      ),
    };
  }

  return { ok: true, auth, org, role: resolvedRole, applyCookies };
}

export type SupporterOrMemberGuardResult =
  | {
      ok: true;
      auth: AuthState;
      org: OrgSummary;
      membership: MembershipWithOrg | null;
      personAccount: PersonAccountWithOrg | null;
      applyCookies: (response: NextResponse) => NextResponse;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export async function requireSupporterOrMember(
  request: NextRequest,
  options: {
    orgSlug: string;
  },
): Promise<SupporterOrMemberGuardResult> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Authentication required", code: "unauthenticated" },
          { status: 401 },
        ),
      ),
    };
  }

  const org = await resolveOrgSummaryBySlug(auth, options.orgSlug);
  if (!org) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization not found", code: "not_found" },
          { status: 404 },
        ),
      ),
    };
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id) ?? null;
  const personAccount =
    auth.personAccounts.find((pa) => pa.org.id === org.id) ?? null;

  if (membership?.role === "admin" && auth.aal !== "aal2") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Multi-factor authentication (TOTP) is required for admin actions",
            code: "mfa_required",
          },
          { status: 403 },
        ),
      ),
    };
  }

  if (!membership && !personAccount) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization access required", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  return { ok: true, auth, org, membership, personAccount, applyCookies };
}

export type PlatformAdminGuardResult =
  | {
      ok: true;
      auth: AuthState;
      applyCookies: (response: NextResponse) => NextResponse;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export function plainNotFoundResponse(): NextResponse {
  return new NextResponse("Not Found", {
    status: 404,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function requirePlatformAdmin(
  request: NextRequest,
): Promise<PlatformAdminGuardResult> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const auth = await resolveAuthState(supabase);

  // Stealth /admin: unauthenticated AND non-platform-admin callers receive
  // the exact same plain 404 response (zero admin surface disclosure).
  if (!auth || !auth.isPlatformAdmin) {
    return {
      ok: false,
      response: applyCookies(plainNotFoundResponse()),
    };
  }

  // Verified platform_admin currently at aal1 steps up cleanly via 403 mfa_required.
  if (auth.aal !== "aal2") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Multi-factor authentication (TOTP) is required",
            code: "mfa_required",
          },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      ),
    };
  }

  return { ok: true, auth, applyCookies };
}

export type OrgRoleGuardResult =
  | {
      ok: true;
      auth: AuthState;
      org: OrgSummary;
      role: OrgRole;
      applyCookies: (response: NextResponse) => NextResponse;
    }
  | {
      ok: false;
      response: NextResponse;
    };

export async function requireOrgRole(
  request: NextRequest,
  options: {
    orgSlug: string;
    allowedRoles: OrgRole[];
    requireActiveOrg: boolean;
  },
): Promise<OrgRoleGuardResult> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Authentication required", code: "unauthenticated" },
          { status: 401 },
        ),
      ),
    };
  }

  const org = await resolveOrgSummaryBySlug(auth, options.orgSlug);
  if (!org) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization not found", code: "not_found" },
          { status: 404 },
        ),
      ),
    };
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  if (!membership) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization membership required", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  // Hard-enforce read-only "View as": if a platform admin has an active view session,
  // block all org mutation/export handlers even if they also hold a membership.
  if (auth.isPlatformAdmin) {
    const { validateOperatorViewSession } = await import(
      "@/lib/auth/operator-view"
    );
    const viewCheck = await validateOperatorViewSession({
      operatorUserId: auth.userId,
      operatorAal: auth.aal,
      targetOrgId: org.id,
      isMutation: true,
      handlerName: `${request.method} ${request.nextUrl.pathname}`,
    });
    if (!viewCheck.ok) {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            { error: viewCheck.error, code: viewCheck.code },
            { status: viewCheck.status, headers: { "Cache-Control": "no-store" } },
          ),
        ),
      };
    }
    if (viewCheck.activeSession) {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            {
              error:
                "Operator View As is strictly read-only. Mutations and exports are blocked.",
              code: "view_as_read_only",
            },
            { status: 403, headers: { "Cache-Control": "no-store" } },
          ),
        ),
      };
    }
  }

  // Admin role ALWAYS requires aal2 MFA across all admin actions.
  if (membership.role === "admin" && auth.aal !== "aal2") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Multi-factor authentication (TOTP) is required for admin actions",
            code: "mfa_required",
          },
          { status: 403 },
        ),
      ),
    };
  }

  if (!options.allowedRoles.includes(membership.role)) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Insufficient role for this action", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  if (options.requireActiveOrg && org.status !== "active") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Organization is suspended and currently read-only",
            code: "org_suspended",
          },
          { status: 403 },
        ),
      ),
    };
  }

  return { ok: true, auth, org, role: membership.role, applyCookies };
}

export type OrgOrPlatformAdminGuardResult =
  | {
      ok: true;
      auth: AuthState;
      org: OrgSummary;
      role: OrgRole | "platform_admin";
      applyCookies: (response: NextResponse) => NextResponse;
    }
  | {
      ok: false;
      response: NextResponse;
    };

/**
 * Guard allowing org members matching `allowedRoles` OR an `aal2` platform_admin
 * (for Batch A Win Plan onboarding and read-only views without requiring a membership row).
 */
export async function requireOrgRoleOrPlatformAdmin(
  request: NextRequest,
  options: {
    orgSlug: string;
    allowedRoles: OrgRole[];
    requireActiveOrg: boolean;
  },
): Promise<OrgOrPlatformAdminGuardResult> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const auth = await resolveAuthState(supabase);

  if (!auth) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Authentication required", code: "unauthenticated" },
          { status: 401 },
        ),
      ),
    };
  }

  const org = await resolveOrgSummaryBySlug(auth, options.orgSlug);
  if (!org) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization not found", code: "not_found" },
          { status: 404 },
        ),
      ),
    };
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  let resolvedRole: OrgRole | "platform_admin";

  if (membership) {
    if (membership.role === "admin" && auth.aal !== "aal2") {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            {
              error: "Multi-factor authentication (TOTP) is required for admin actions",
              code: "mfa_required",
            },
            { status: 403 },
          ),
        ),
      };
    }

    if (options.allowedRoles.includes(membership.role)) {
      resolvedRole = membership.role;
    } else if (auth.isPlatformAdmin) {
      if (auth.aal !== "aal2") {
        return {
          ok: false,
          response: applyCookies(
            NextResponse.json(
              {
                error: "Multi-factor authentication (TOTP) is required for operator actions",
                code: "mfa_required",
              },
              { status: 403 },
            ),
          ),
        };
      }
      resolvedRole = "platform_admin";
    } else {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            { error: "Insufficient role for this action", code: "forbidden" },
            { status: 403 },
          ),
        ),
      };
    }
  } else if (auth.isPlatformAdmin) {
    if (auth.aal !== "aal2") {
      return {
        ok: false,
        response: applyCookies(
          NextResponse.json(
            {
              error: "Multi-factor authentication (TOTP) is required for operator actions",
              code: "mfa_required",
            },
            { status: 403 },
          ),
        ),
      };
    }
    resolvedRole = "platform_admin";
  } else {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Organization membership required", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  if (options.requireActiveOrg && org.status !== "active") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Organization is suspended and currently read-only",
            code: "org_suspended",
          },
          { status: 403 },
        ),
      ),
    };
  }

  return { ok: true, auth, org, role: resolvedRole, applyCookies };
}

export async function writeAuditLog(params: {
  orgId: string | null;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const admin = createSupabaseAdminClient();
  const scrubbedMetadata = (scrubPii(params.metadata ?? {}) ?? {}) as NonNullable<Json>;

  const { error } = await admin.from("audit_log").insert({
    org_id: params.orgId,
    actor_user_id: params.actorUserId,
    action: params.action,
    target_type: params.targetType,
    target_id: params.targetId,
    metadata: scrubbedMetadata,
  });

  if (error) {
    logger.error("Failed to write audit_log entry", {
      action: params.action,
      targetType: params.targetType,
      err: error.message,
    });
    throw new Error(`Audit log write failed: ${error.message}`);
  }
}
