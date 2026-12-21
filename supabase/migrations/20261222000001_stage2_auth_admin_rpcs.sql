-- Stage 2 Migration: Locked-down service_role RPCs for Auth, Invites, and Operator MFA Reset
-- Governing spec: docs/v0-build-spec.md Section 4 & AGENTS.md Rule 4

-- ---------------------------------------------------------------------------
-- 1. O(1) lookup of existing auth.users row by email (for existing-user invites)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_auth_user_id_by_email(p_email text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT u.id
  FROM auth.users u
  WHERE lower(u.email) = lower(btrim(p_email))
    AND u.deleted_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_auth_user_id_by_email(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_auth_user_id_by_email(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. List org members with auth.users email for admin team management
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_org_members(p_org_id uuid)
RETURNS TABLE (
  membership_id uuid,
  user_id uuid,
  email text,
  role text,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    m.id AS membership_id,
    m.user_id,
    coalesce(u.email::text, '') AS email,
    m.role,
    m.created_at
  FROM public.memberships m
  LEFT JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = p_org_id
  ORDER BY m.role ASC, m.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.list_org_members(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_org_members(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Inspect org admin accessibility & verified TOTP factor counts (MFA reset guard)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_org_admin_accessibility(p_org_id uuid)
RETURNS TABLE (
  user_id uuid,
  email text,
  is_banned boolean,
  is_deleted boolean,
  verified_totp_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    m.user_id,
    coalesce(u.email::text, '') AS email,
    (u.banned_until IS NOT NULL AND u.banned_until > now()) AS is_banned,
    (u.deleted_at IS NOT NULL) AS is_deleted,
    (
      SELECT count(*)::int
      FROM auth.mfa_factors f
      WHERE f.user_id = m.user_id
        AND f.factor_type = 'totp'
        AND f.status = 'verified'
    ) AS verified_totp_count
  FROM public.memberships m
  LEFT JOIN auth.users u ON u.id = m.user_id
  WHERE m.org_id = p_org_id
    AND m.role = 'admin'
  ORDER BY m.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.list_org_admin_accessibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_org_admin_accessibility(uuid) TO service_role;
