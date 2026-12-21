-- Stage 1 Migration 3: Public Views, Private RLS Helpers, RLS Policies, Explicit Grants
-- Governing spec: docs/v0-build-spec.md Section 5 & AGENTS.md Rules 3-4

-- ---------------------------------------------------------------------------
-- 1. Revoke default privileges on public schema & enforce explicit grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Enable RLS on all 16 tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_private_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_private_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_suppressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rsvps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_manage_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminder_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 3. Public views (security_invoker = false, security_barrier = true)
--    These are the ONLY objects anon can SELECT.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.public_orgs
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  o.id,
  o.name,
  o.slug,
  o.logo_url,
  o.brand_color,
  o.timezone,
  o.external_donate_url
FROM public.orgs o
WHERE o.status = 'active';

CREATE OR REPLACE VIEW public.public_events
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  e.id,
  e.org_id,
  e.title,
  e.description,
  e.event_type,
  e.location_type,
  CASE WHEN e.address_public THEN e.address_text ELSE NULL END AS address_text,
  e.address_public,
  e.host_name,
  e.created_at
FROM public.events e
INNER JOIN public.orgs o ON o.id = e.org_id
WHERE o.status = 'active'
  AND e.status = 'published'
  AND e.visibility = 'public';

CREATE OR REPLACE VIEW public.public_shifts
WITH (security_invoker = false, security_barrier = true) AS
SELECT
  s.id,
  s.event_id,
  s.org_id,
  s.starts_at,
  s.ends_at,
  s.capacity,
  s.status,
  (
    SELECT count(*)::int
    FROM public.rsvps r
    WHERE r.shift_id = s.id
      AND r.status IN ('confirmed', 'attended', 'no_show')
  ) AS taken_spots
FROM public.shifts s
INNER JOIN public.public_events pe
  ON pe.id = s.event_id
 AND pe.org_id = s.org_id;

GRANT SELECT ON public.public_orgs, public.public_events, public.public_shifts
  TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Non-recursive RLS helpers in non-exposed private schema
-- ---------------------------------------------------------------------------
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    auth.uid() IS NOT NULL
    AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
    AND EXISTS (
      SELECT 1
      FROM public.platform_admins pa
      WHERE pa.user_id = auth.uid()
    );
$$;

CREATE OR REPLACE FUNCTION private.user_org_role(p_org_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    CASE
      WHEN m.role = 'admin' AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2' THEN 'admin'
      WHEN m.role = 'organizer' THEN 'organizer'
      ELSE NULL
    END
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = auth.uid()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION private.is_platform_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.is_platform_admin() TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.user_org_role(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.user_org_role(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Authenticated SELECT-only grants & RLS policies (8 dashboard tables)
--    Zero client-side writes anywhere. Zero access to the 8 server-only tables.
-- ---------------------------------------------------------------------------
GRANT SELECT ON
  public.orgs,
  public.org_private_settings,
  public.events,
  public.event_private_details,
  public.shifts,
  public.people,
  public.rsvps,
  public.memberships
TO authenticated;

CREATE POLICY orgs_select_authenticated
  ON public.orgs
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(id) IN ('admin', 'organizer')
  );

CREATE POLICY org_private_settings_select_authenticated
  ON public.org_private_settings
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY events_select_authenticated
  ON public.events
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY event_private_details_select_authenticated
  ON public.event_private_details
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY shifts_select_authenticated
  ON public.shifts
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY people_select_authenticated
  ON public.people
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY rsvps_select_authenticated
  ON public.rsvps
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY memberships_select_authenticated
  ON public.memberships
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );
