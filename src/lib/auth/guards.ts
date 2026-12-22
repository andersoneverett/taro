import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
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

export async function resolveAuthState(
  supabase: SupabaseClient<Database>,
): Promise<AuthState | null> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return null;
  }

  const [{ data: aalData }, { data: factorsData }] = await Promise.all([
    supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    supabase.auth.mfa.listFactors(),
  ]);

  const currentLevel = aalData?.currentLevel;
  const aal: "aal1" | "aal2" | null =
    currentLevel === "aal2" ? "aal2" : currentLevel === "aal1" ? "aal1" : null;

  const verifiedTotpFactorIds = (factorsData?.totp ?? [])
    .filter((factor) => factor.status === "verified")
    .map((factor) => factor.id);

  const admin = createSupabaseAdminClient();

  const [
    { data: platformRow },
    { data: membershipRows },
    { data: personAccountRows },
  ] = await Promise.all([
    admin
      .from("platform_admins")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle(),
    admin
      .from("memberships")
      .select(
        "id, role, can_call_time, orgs!inner(id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at)",
      )
      .eq("user_id", user.id),
    admin
      .from("person_accounts")
      .select(
        "id, person_id, orgs!inner(id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at)",
      )
      .eq("user_id", user.id),
  ]);

  const isPlatformAdmin = Boolean(platformRow);

  const memberships: MembershipWithOrg[] = (membershipRows ?? []).map((row) => {
    const orgRecord = Array.isArray(row.orgs) ? row.orgs[0]! : row.orgs;
    return {
      membershipId: row.id,
      role: row.role as OrgRole,
      canCallTime: Boolean(row.can_call_time),
      org: {
        id: orgRecord.id,
        name: orgRecord.name,
        slug: orgRecord.slug,
        brand_color: orgRecord.brand_color,
        timezone: orgRecord.timezone,
        logo_url: orgRecord.logo_url,
        external_donate_url: orgRecord.external_donate_url,
        status: orgRecord.status as "active" | "suspended",
        suspended_at: orgRecord.suspended_at,
      },
    };
  });

  const personAccounts: PersonAccountWithOrg[] = (personAccountRows ?? []).map(
    (row) => {
      const orgRecord = Array.isArray(row.orgs) ? row.orgs[0]! : row.orgs;
      return {
        personAccountId: row.id,
        personId: row.person_id,
        org: {
          id: orgRecord.id,
          name: orgRecord.name,
          slug: orgRecord.slug,
          brand_color: orgRecord.brand_color,
          timezone: orgRecord.timezone,
          logo_url: orgRecord.logo_url,
          external_donate_url: orgRecord.external_donate_url,
          status: orgRecord.status as "active" | "suspended",
          suspended_at: orgRecord.suspended_at,
        },
      };
    },
  );

  // Per-org financial MFA is enforced on financial surfaces, NOT globally for organizers.
  const requiresMfa =
    isPlatformAdmin || memberships.some((m) => m.role === "admin");

  return {
    userId: user.id,
    email: user.email ?? "",
    aal,
    hasVerifiedTotp: verifiedTotpFactorIds.length > 0,
    verifiedTotpFactorIds,
    isPlatformAdmin,
    memberships,
    personAccounts,
    requiresMfa,
  };
}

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

  const admin = createSupabaseAdminClient();
  const { data: orgRow } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at",
    )
    .eq("slug", options.orgSlug.trim().toLowerCase())
    .maybeSingle();

  if (!orgRow) {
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

  const org: OrgSummary = {
    id: orgRow.id,
    name: orgRow.name,
    slug: orgRow.slug,
    brand_color: orgRow.brand_color,
    timezone: orgRow.timezone,
    logo_url: orgRow.logo_url,
    external_donate_url: orgRow.external_donate_url,
    status: orgRow.status as "active" | "suspended",
    suspended_at: orgRow.suspended_at,
  };

  const membership = auth.memberships.find((m) => m.org.id === orgRow.id);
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

  const admin = createSupabaseAdminClient();
  const { data: orgRow } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at",
    )
    .eq("slug", options.orgSlug.trim().toLowerCase())
    .maybeSingle();

  if (!orgRow) {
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

  const org: OrgSummary = {
    id: orgRow.id,
    name: orgRow.name,
    slug: orgRow.slug,
    brand_color: orgRow.brand_color,
    timezone: orgRow.timezone,
    logo_url: orgRow.logo_url,
    external_donate_url: orgRow.external_donate_url,
    status: orgRow.status as "active" | "suspended",
    suspended_at: orgRow.suspended_at,
  };

  const membership =
    auth.memberships.find((m) => m.org.id === orgRow.id) ?? null;
  const personAccount =
    auth.personAccounts.find((pa) => pa.org.id === orgRow.id) ?? null;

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

export async function requirePlatformAdmin(
  request: NextRequest,
): Promise<PlatformAdminGuardResult> {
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

  if (!auth.isPlatformAdmin) {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          { error: "Platform operator access required", code: "forbidden" },
          { status: 403 },
        ),
      ),
    };
  }

  if (auth.aal !== "aal2") {
    return {
      ok: false,
      response: applyCookies(
        NextResponse.json(
          {
            error: "Multi-factor authentication (TOTP) is required",
            code: "mfa_required",
          },
          { status: 403 },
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

  const admin = createSupabaseAdminClient();
  const { data: orgRow } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at",
    )
    .eq("slug", options.orgSlug.trim().toLowerCase())
    .maybeSingle();

  if (!orgRow) {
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

  const membership = auth.memberships.find((m) => m.org.id === orgRow.id);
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

  const org: OrgSummary = {
    id: orgRow.id,
    name: orgRow.name,
    slug: orgRow.slug,
    brand_color: orgRow.brand_color,
    timezone: orgRow.timezone,
    logo_url: orgRow.logo_url,
    external_donate_url: orgRow.external_donate_url,
    status: orgRow.status as "active" | "suspended",
    suspended_at: orgRow.suspended_at,
  };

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

  const admin = createSupabaseAdminClient();
  const { data: orgRow } = await admin
    .from("orgs")
    .select(
      "id, name, slug, brand_color, timezone, logo_url, external_donate_url, status, suspended_at",
    )
    .eq("slug", options.orgSlug.trim().toLowerCase())
    .maybeSingle();

  if (!orgRow) {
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

  const org: OrgSummary = {
    id: orgRow.id,
    name: orgRow.name,
    slug: orgRow.slug,
    brand_color: orgRow.brand_color,
    timezone: orgRow.timezone,
    logo_url: orgRow.logo_url,
    external_donate_url: orgRow.external_donate_url,
    status: orgRow.status as "active" | "suspended",
    suspended_at: orgRow.suspended_at,
  };

  const membership = auth.memberships.find((m) => m.org.id === orgRow.id);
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
