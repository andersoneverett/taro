-- Batch C3c-1: Free-Beta Essentials — Schema, Lifecycle, Quota Ledger, Sample Triggers & RPCs
-- Governing spec: docs/batch-c3c-beta-essentials-spec.md (v1.0 Frozen)

-- ---------------------------------------------------------------------------
-- 1. Preflight Validation for Existing orgs Rows
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_bad_slug text;
  v_dup_canonical text;
BEGIN
  -- Backfill suspended_at on any pre-existing suspended row before adding lifecycle mutex CHECK.
  UPDATE public.orgs
  SET suspended_at = coalesce(suspended_at, now())
  WHERE status = 'suspended' AND suspended_at IS NULL;

  SELECT o.slug INTO v_bad_slug
  FROM public.orgs o
  WHERE o.slug !~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$'
     OR o.slug LIKE 'xn--%'
     OR o.slug IN (
       'admin', 'app', 'api', 'auth', 'login', 'logout', 'm', 'manage',
       'unsubscribe', 'health', 'webhooks', 'events', 'public', 'static',
       'assets', '_next', 'robots', 'sitemap', 'www', 'mail', 'me', 'docs',
       'contact', 'privacy', 'terms', 'h', 'taro', 'request-access', 'get-started'
     )
  LIMIT 1;

  IF v_bad_slug IS NOT NULL THEN
    RAISE EXCEPTION 'Existing org slug % violates Batch C3c handle rules', v_bad_slug;
  END IF;

  SELECT replace(lower(o.slug), '-', '') INTO v_dup_canonical
  FROM public.orgs o
  GROUP BY replace(lower(o.slug), '-', '')
  HAVING count(*) > 1
  LIMIT 1;

  IF v_dup_canonical IS NOT NULL THEN
    RAISE EXCEPTION 'Duplicate canonical org handle detected: %', v_dup_canonical;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Alter Existing Tables
-- ---------------------------------------------------------------------------

-- 2.1 public.orgs
ALTER TABLE public.orgs
  DROP CONSTRAINT IF EXISTS orgs_status_check,
  DROP CONSTRAINT IF EXISTS orgs_slug_format_check,
  DROP CONSTRAINT IF EXISTS orgs_slug_reserved_check;

ALTER TABLE public.orgs
  ADD COLUMN org_type text CHECK (org_type IS NULL OR org_type IN (
    'local_race', 'county_state_race', 'issue_advocacy', 'neighborhood_civic', 'coalition_union', 'other'
  )),
  ADD COLUMN team_size text CHECK (team_size IS NULL OR team_size IN (
    'solo', '2_5', '6_15', '16_50', '50_plus'
  )),
  ADD COLUMN slug_canonical text GENERATED ALWAYS AS (replace(lower(slug), '-', '')) STORED,
  ADD COLUMN has_sample_data boolean NOT NULL DEFAULT false,
  ADD COLUMN broadcast_approved_at timestamptz,
  ADD COLUMN paused_at timestamptz,
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN purge_after timestamptz,
  ADD COLUMN logo_storage_key text,
  ADD COLUMN daily_broadcast_cap integer NOT NULL DEFAULT 10 CHECK (daily_broadcast_cap BETWEEN 0 AND 10000),
  ADD COLUMN monthly_broadcast_cap integer NOT NULL DEFAULT 250 CHECK (monthly_broadcast_cap BETWEEN 0 AND 100000),
  ADD CONSTRAINT orgs_status_check CHECK (status IN ('active', 'paused', 'suspended', 'deleted')),
  ADD CONSTRAINT orgs_lifecycle_mutex_check CHECK (
    (status = 'active' AND paused_at IS NULL AND suspended_at IS NULL AND deleted_at IS NULL)
    OR (status = 'paused' AND paused_at IS NOT NULL AND deleted_at IS NULL)
    OR (status = 'suspended' AND suspended_at IS NOT NULL AND deleted_at IS NULL)
    OR (status = 'deleted' AND deleted_at IS NOT NULL AND paused_at IS NULL)
  ),
  ADD CONSTRAINT orgs_slug_format_check CHECK (
    slug ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$'
    AND slug NOT LIKE 'xn--%'
  ),
  ADD CONSTRAINT orgs_slug_reserved_check CHECK (
    slug NOT IN (
      'admin', 'app', 'api', 'auth', 'login', 'logout', 'm', 'manage',
      'unsubscribe', 'health', 'webhooks', 'events', 'public', 'static',
      'assets', '_next', 'robots', 'sitemap', 'www', 'mail', 'me', 'docs',
      'contact', 'privacy', 'terms', 'h', 'taro', 'request-access', 'get-started'
    )
  );

CREATE UNIQUE INDEX orgs_slug_canonical_uidx ON public.orgs (slug_canonical);

-- 2.2 public.events
ALTER TABLE public.events
  ADD COLUMN hero_image_url text CHECK (hero_image_url IS NULL OR char_length(hero_image_url) <= 500),
  ADD COLUMN hero_storage_key text,
  ADD COLUMN accessibility_flags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN accessibility_note text CHECK (accessibility_note IS NULL OR char_length(accessibility_note) <= 500),
  ADD COLUMN event_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN geo_lat double precision,
  ADD COLUMN geo_lng double precision,
  ADD COLUMN is_sample boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT events_private_no_coords_check CHECK (
    address_public = true OR (geo_lat IS NULL AND geo_lng IS NULL)
  );

-- 2.3 public.people
ALTER TABLE public.people
  ADD COLUMN is_sample boolean NOT NULL DEFAULT false;

-- 2.4 public.supporter_activities
ALTER TABLE public.supporter_activities
  ADD COLUMN due_at timestamptz;

CREATE INDEX supporter_activities_org_due_idx
  ON public.supporter_activities (org_id, person_id, due_at ASC)
  WHERE status = 'planned' AND due_at IS NOT NULL;

-- 2.5 public.call_sessions
ALTER TABLE public.call_sessions
  ADD COLUMN client_request_id text;

CREATE UNIQUE INDEX call_sessions_org_client_req_uidx
  ON public.call_sessions (org_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

-- 2.6 public.email_outbox status CHECK -> include 'cancelled'
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_catalog.pg_constraint c
  JOIN pg_catalog.pg_class t ON t.oid = c.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
  WHERE n.nspname = 'public'
    AND t.relname = 'email_outbox'
    AND c.contype = 'c'
    AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%status%pending%claimed%sent%failed%unknown%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.email_outbox DROP CONSTRAINT %I', v_conname);
  END IF;
END;
$$;

ALTER TABLE public.email_outbox
  ADD CONSTRAINT email_outbox_status_check CHECK (
    status IN ('pending', 'claimed', 'sent', 'failed', 'unknown', 'cancelled')
  );

-- ---------------------------------------------------------------------------
-- 3. New Server-Only RLS-Forced Tables
-- ---------------------------------------------------------------------------

-- 3.1 public.pending_org_signups
CREATE TABLE public.pending_org_signups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_request_id text NOT NULL CHECK (char_length(trim(client_request_id)) BETWEEN 8 AND 128),
  payload_hash text NOT NULL CHECK (char_length(trim(payload_hash)) BETWEEN 16 AND 128),
  email_hash text NOT NULL CHECK (char_length(trim(email_hash)) BETWEEN 16 AND 128),
  org_name text NOT NULL CHECK (char_length(trim(org_name)) BETWEEN 2 AND 120),
  slug text NOT NULL CHECK (
    slug ~ '^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$'
    AND slug NOT LIKE 'xn--%'
    AND slug NOT IN (
      'admin', 'app', 'api', 'auth', 'login', 'logout', 'm', 'manage',
      'unsubscribe', 'health', 'webhooks', 'events', 'public', 'static',
      'assets', '_next', 'robots', 'sitemap', 'www', 'mail', 'me', 'docs',
      'contact', 'privacy', 'terms', 'h', 'taro', 'request-access', 'get-started'
    )
  ),
  org_type text CHECK (org_type IS NULL OR org_type IN (
    'local_race', 'county_state_race', 'issue_advocacy', 'neighborhood_civic', 'coalition_union', 'other'
  )),
  team_size text CHECK (team_size IS NULL OR team_size IN (
    'solo', '2_5', '6_15', '16_50', '50_plus'
  )),
  seed_sample_data boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  provisioned_org_id uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email_hash, client_request_id)
);

ALTER TABLE public.pending_org_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_org_signups FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.pending_org_signups FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pending_org_signups TO service_role;

-- 3.2 public.email_quota_global (singleton id = 1)
CREATE TABLE public.email_quota_global (
  id smallint PRIMARY KEY CHECK (id = 1),
  global_daily_cap integer NOT NULL DEFAULT 95 CHECK (global_daily_cap >= 0),
  transactional_reserve integer NOT NULL DEFAULT 35 CHECK (transactional_reserve >= 0),
  broadcast_daily_pool integer NOT NULL DEFAULT 60 CHECK (broadcast_daily_pool >= 0),
  global_monthly_cap integer NOT NULL DEFAULT 2800 CHECK (global_monthly_cap >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (transactional_reserve + broadcast_daily_pool <= global_daily_cap)
);

INSERT INTO public.email_quota_global (
  id, global_daily_cap, transactional_reserve, broadcast_daily_pool, global_monthly_cap
) VALUES (1, 95, 35, 60, 2800)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.email_quota_global ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_quota_global FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_quota_global FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.email_quota_global TO service_role;

-- 3.3 public.email_quota_reservations
CREATE TABLE public.email_quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  outbox_id uuid NOT NULL UNIQUE,
  email_class text NOT NULL CHECK (email_class IN ('transactional', 'broadcast', 'invite', 'support')),
  quota_day_utc date NOT NULL,
  quota_month_utc date NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'sent', 'released')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX email_quota_res_day_idx
  ON public.email_quota_reservations (quota_day_utc, status, email_class);
CREATE INDEX email_quota_res_month_idx
  ON public.email_quota_reservations (quota_month_utc, status, email_class);
CREATE INDEX email_quota_res_org_day_idx
  ON public.email_quota_reservations (org_id, quota_day_utc, status, email_class)
  WHERE org_id IS NOT NULL;

CREATE TRIGGER trg_email_quota_reservations_updated_at
  BEFORE UPDATE ON public.email_quota_reservations
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.email_quota_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_quota_reservations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_quota_reservations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.email_quota_reservations TO service_role;

-- 3.4 public.operator_view_sessions
CREATE TABLE public.operator_view_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  target_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 240),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz
);

CREATE UNIQUE INDEX operator_view_sessions_active_uidx
  ON public.operator_view_sessions (operator_user_id)
  WHERE ended_at IS NULL;

ALTER TABLE public.operator_view_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operator_view_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.operator_view_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.operator_view_sessions TO service_role;

-- 3.5 public.support_messages
CREATE TABLE public.support_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_email text NOT NULL,
  subject text NOT NULL CHECK (char_length(trim(subject)) BETWEEN 1 AND 160),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 4000),
  page_path text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.support_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_messages FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.support_messages TO service_role;

-- 3.6 public.storage_cleanup_queue
CREATE TABLE public.storage_cleanup_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.storage_cleanup_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_cleanup_queue FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.storage_cleanup_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.storage_cleanup_queue TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Canonical Lifecycle Helper, Coordinate Trigger & Sample-Adoption Triggers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.is_org_operational(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.orgs o
    WHERE o.id = p_org_id
      AND o.status = 'active'
      AND o.paused_at IS NULL
      AND o.suspended_at IS NULL
      AND o.deleted_at IS NULL
  );
$$;

REVOKE ALL ON FUNCTION private.is_org_operational(uuid) FROM PUBLIC, anon, authenticated;

-- Coordinate safety trigger: null geo_lat/geo_lng when private, virtual, or address changed.
CREATE OR REPLACE FUNCTION private.enforce_event_coords_safety()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.address_public = false
     OR NEW.location_type = 'virtual'
     OR (TG_OP = 'UPDATE' AND NEW.address_text IS DISTINCT FROM OLD.address_text) THEN
    NEW.geo_lat := NULL;
    NEW.geo_lng := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_event_coords_safety() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_events_coords_safety
  BEFORE INSERT OR UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.enforce_event_coords_safety();

-- Sample-adoption trigger on events (UPDATE only — never INSERT).
CREATE OR REPLACE FUNCTION private.adopt_sample_event_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.is_sample = true AND (
    NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.event_type IS DISTINCT FROM OLD.event_type
    OR NEW.location_type IS DISTINCT FROM OLD.location_type
    OR NEW.address_text IS DISTINCT FROM OLD.address_text
    OR NEW.address_public IS DISTINCT FROM OLD.address_public
    OR NEW.visibility IS DISTINCT FROM OLD.visibility
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.host_name IS DISTINCT FROM OLD.host_name
    OR NEW.hero_image_url IS DISTINCT FROM OLD.hero_image_url
    OR NEW.accessibility_flags IS DISTINCT FROM OLD.accessibility_flags
    OR NEW.accessibility_note IS DISTINCT FROM OLD.accessibility_note
    OR NEW.event_tags IS DISTINCT FROM OLD.event_tags
  ) THEN
    NEW.is_sample := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_event_on_update() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_events_adopt_sample_on_update
  BEFORE UPDATE ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_event_on_update();

-- Sample-adoption trigger on people (UPDATE only — never INSERT).
CREATE OR REPLACE FUNCTION private.adopt_sample_person_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.is_sample = true AND (
    NEW.first_name IS DISTINCT FROM OLD.first_name
    OR NEW.last_name IS DISTINCT FROM OLD.last_name
    OR NEW.email IS DISTINCT FROM OLD.email
    OR NEW.phone IS DISTINCT FROM OLD.phone
    OR NEW.notes IS DISTINCT FROM OLD.notes
    OR NEW.ward_precinct IS DISTINCT FROM OLD.ward_precinct
    OR NEW.preferred_language IS DISTINCT FROM OLD.preferred_language
    OR NEW.skills IS DISTINCT FROM OLD.skills
    OR NEW.availability IS DISTINCT FROM OLD.availability
    OR NEW.interests IS DISTINCT FROM OLD.interests
    OR NEW.owner_person_id IS DISTINCT FROM OLD.owner_person_id
    OR NEW.pipeline_stage IS DISTINCT FROM OLD.pipeline_stage
    OR NEW.next_follow_up_at IS DISTINCT FROM OLD.next_follow_up_at
    OR NEW.next_follow_up_note IS DISTINCT FROM OLD.next_follow_up_note
  ) THEN
    NEW.is_sample := false;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_person_on_update() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_people_adopt_sample_on_update
  BEFORE UPDATE ON public.people
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_person_on_update();

-- Real child-reference sample-adoption triggers (AFTER INSERT).
CREATE OR REPLACE FUNCTION private.adopt_sample_on_event_and_person_ref()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.events
  SET is_sample = false
  WHERE id = NEW.event_id AND org_id = NEW.org_id AND is_sample = true;

  UPDATE public.people
  SET is_sample = false
  WHERE id = NEW.person_id AND org_id = NEW.org_id AND is_sample = true;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_on_event_and_person_ref() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_rsvps_adopt_sample
  AFTER INSERT ON public.rsvps
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_event_and_person_ref();

CREATE TRIGGER trg_waitlist_adopt_sample
  AFTER INSERT ON public.shift_waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_event_and_person_ref();

CREATE TRIGGER trg_event_hosts_adopt_sample
  AFTER INSERT ON public.event_hosts
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_event_and_person_ref();

CREATE OR REPLACE FUNCTION private.adopt_sample_on_person_ref()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.people
  SET is_sample = false
  WHERE id = NEW.person_id AND org_id = NEW.org_id AND is_sample = true;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_on_person_ref() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_supporter_activities_adopt_sample
  AFTER INSERT ON public.supporter_activities
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_person_ref();

CREATE TRIGGER trg_call_queue_items_adopt_sample
  AFTER INSERT ON public.call_queue_items
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_person_ref();

CREATE TRIGGER trg_call_results_adopt_sample
  AFTER INSERT ON public.call_results
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_person_ref();

CREATE TRIGGER trg_person_accounts_adopt_sample
  AFTER INSERT ON public.person_accounts
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_person_ref();

CREATE OR REPLACE FUNCTION private.adopt_sample_on_debrief_ref()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.event_id IS NOT NULL THEN
    UPDATE public.events
    SET is_sample = false
    WHERE id = NEW.event_id AND org_id = NEW.org_id AND is_sample = true;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_on_debrief_ref() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_shift_debriefs_adopt_sample
  AFTER INSERT ON public.shift_debriefs
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_debrief_ref();

CREATE OR REPLACE FUNCTION private.adopt_sample_on_call_session_event_ref()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.target_event_id IS NOT NULL THEN
    UPDATE public.events
    SET is_sample = false
    WHERE id = NEW.target_event_id AND org_id = NEW.org_id AND is_sample = true;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.adopt_sample_on_call_session_event_ref() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_call_sessions_adopt_sample
  AFTER INSERT ON public.call_sessions
  FOR EACH ROW EXECUTE FUNCTION private.adopt_sample_on_call_session_event_ref();

-- ---------------------------------------------------------------------------
-- 5. Updated Public Views (security_invoker = false, security_barrier = true)
-- ---------------------------------------------------------------------------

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
  e.created_at,
  e.series_id,
  e.occurrence_index,
  e.hero_image_url,
  e.accessibility_flags,
  e.accessibility_note,
  e.event_tags,
  CASE
    WHEN e.address_public AND e.geo_lat IS NOT NULL THEN round(e.geo_lat::numeric, 3)::double precision
    ELSE NULL
  END AS geo_lat,
  CASE
    WHEN e.address_public AND e.geo_lng IS NOT NULL THEN round(e.geo_lng::numeric, 3)::double precision
    ELSE NULL
  END AS geo_lng
FROM public.events e
INNER JOIN public.orgs o ON o.id = e.org_id
WHERE o.status = 'active'
  AND o.paused_at IS NULL
  AND o.suspended_at IS NULL
  AND o.deleted_at IS NULL
  AND e.status = 'published'
  AND e.visibility = 'public'
  AND e.is_sample = false;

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
  ) AS taken_spots,
  s.waitlist_enabled,
  EXISTS (
    SELECT 1
    FROM public.shift_waitlist_entries w
    WHERE w.shift_id = s.id
      AND w.org_id = s.org_id
      AND w.status = 'waiting'
  ) AS has_waitlist
FROM public.shifts s
INNER JOIN public.events e ON e.id = s.event_id AND e.org_id = s.org_id
INNER JOIN public.orgs o ON o.id = s.org_id
WHERE o.status = 'active'
  AND o.paused_at IS NULL
  AND o.suspended_at IS NULL
  AND o.deleted_at IS NULL
  AND e.status = 'published'
  AND e.visibility = 'public'
  AND e.is_sample = false;

GRANT SELECT ON public.public_orgs, public.public_events, public.public_shifts
  TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Hardened Existing RPCs: claim_outbox_batch, claim_outbox_row, cancel_rsvp
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_outbox_batch(
  p_batch_size integer DEFAULT 25
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  person_id uuid,
  event_id uuid,
  kind text,
  payload jsonb,
  attempt_count smallint,
  claim_expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100));
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT eo.id
    FROM public.email_outbox eo
    INNER JOIN public.orgs o ON o.id = eo.org_id
    WHERE (
      eo.status = 'pending'
      OR eo.status = 'failed'
      OR (eo.status = 'claimed' AND eo.claim_expires_at <= now())
    )
      AND eo.attempt_count < 3
      AND (
        (
          o.status = 'active'
          AND o.paused_at IS NULL
          AND o.suspended_at IS NULL
          AND o.deleted_at IS NULL
        )
        OR eo.kind = 'rsvp_cancelled'
      )
    ORDER BY eo.created_at ASC, eo.id ASC
    LIMIT v_limit
    FOR UPDATE OF eo SKIP LOCKED
  )
  UPDATE public.email_outbox eo
  SET status = 'claimed',
      attempt_count = eo.attempt_count + 1,
      claim_expires_at = now() + interval '5 minutes'
  FROM candidates c
  WHERE eo.id = c.id
  RETURNING
    eo.id,
    eo.org_id,
    eo.person_id,
    eo.event_id,
    eo.kind,
    eo.payload,
    eo.attempt_count,
    eo.claim_expires_at,
    eo.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_outbox_batch(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_batch(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_outbox_row(
  p_outbox_id uuid
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  person_id uuid,
  event_id uuid,
  kind text,
  payload jsonb,
  attempt_count smallint,
  claim_expires_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT eo.id
    FROM public.email_outbox eo
    INNER JOIN public.orgs o ON o.id = eo.org_id
    WHERE eo.id = p_outbox_id
      AND (
        eo.status = 'pending'
        OR eo.status = 'failed'
        OR (eo.status = 'claimed' AND eo.claim_expires_at <= now())
      )
      AND eo.attempt_count < 3
      AND (
        (
          o.status = 'active'
          AND o.paused_at IS NULL
          AND o.suspended_at IS NULL
          AND o.deleted_at IS NULL
        )
        OR eo.kind = 'rsvp_cancelled'
      )
    FOR UPDATE OF eo SKIP LOCKED
  )
  UPDATE public.email_outbox eo
  SET status = 'claimed',
      attempt_count = eo.attempt_count + 1,
      claim_expires_at = now() + interval '5 minutes'
  FROM candidate c
  WHERE eo.id = c.id
  RETURNING
    eo.id,
    eo.org_id,
    eo.person_id,
    eo.event_id,
    eo.kind,
    eo.payload,
    eo.attempt_count,
    eo.claim_expires_at,
    eo.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_outbox_row(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_row(uuid) TO service_role;

-- cancel_rsvp: allow RSVP-cancel links when paused or deleted; skip waitlist promotion unless operational.
CREATE OR REPLACE FUNCTION public.cancel_rsvp(
  p_manage_token_hash text,
  p_min_key_ver smallint,
  p_shift_id uuid,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  outcome text,
  outbox_id uuid,
  cancelled_rsvp_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_token public.event_manage_tokens%ROWTYPE;
  v_org_status text;
  v_max_ends_at timestamptz;
  v_rsvp public.rsvps%ROWTYPE;
  v_shift public.shifts%ROWTYPE;
  v_outbox_id uuid;
BEGIN
  SELECT * INTO v_token
  FROM public.event_manage_tokens emt
  WHERE emt.token_hash = p_manage_token_hash;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid manage link'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_token.key_version < p_min_key_ver THEN
    RAISE EXCEPTION 'Manage link has been revoked'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = v_token.org_id;

  IF NOT FOUND OR v_org_status NOT IN ('active', 'paused', 'deleted') THEN
    RAISE EXCEPTION 'Organization is unavailable'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT max(s.ends_at) INTO v_max_ends_at
  FROM public.shifts s
  WHERE s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id;

  IF v_max_ends_at IS NULL OR now() > v_max_ends_at + interval '72 hours' THEN
    RAISE EXCEPTION 'Manage link has expired'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Global Lock Hierarchy: shifts (3) -> people (4) -> rsvps (6) -> shift_waitlist_entries (7)
  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No cancellable confirmed RSVP found for this shift'
      USING ERRCODE = 'no_data_found';
  END IF;

  PERFORM 1
  FROM public.people p
  WHERE p.id = v_token.person_id
    AND p.org_id = v_token.org_id
  FOR UPDATE;

  SELECT * INTO v_rsvp
  FROM public.rsvps r
  WHERE r.org_id = v_token.org_id
    AND r.event_id = v_token.event_id
    AND r.person_id = v_token.person_id
    AND r.shift_id = p_shift_id
    AND r.status = 'confirmed'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No cancellable confirmed RSVP found for this shift'
      USING ERRCODE = 'no_data_found';
  END IF;

  UPDATE public.rsvps
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = v_rsvp.id
    AND org_id = v_token.org_id;

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    v_token.org_id,
    v_token.person_id,
    v_token.event_id,
    'rsvp_cancelled',
    jsonb_build_object(
      'ics_method', 'CANCEL',
      'manage_token_id', v_token.id,
      'shift_ids', jsonb_build_array(v_shift.id),
      'rsvp_ids', jsonb_build_array(v_rsvp.id),
      'shifts', jsonb_build_array(
        jsonb_build_object(
          'shift_id', v_shift.id,
          'sequence', v_shift.sequence,
          'starts_at', v_shift.starts_at,
          'ends_at', v_shift.ends_at
        )
      )
    )
  )
  RETURNING id INTO v_outbox_id;

  -- Skip waitlist promotion when org is paused/suspended/deleted.
  IF private.is_org_operational(v_token.org_id) THEN
    PERFORM private.promote_waitlist_for_shift(
      v_token.org_id,
      v_shift.id,
      p_preallocated_manage_tokens
    );
  END IF;

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_rsvp(text, smallint, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_rsvp(text, smallint, uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. New SECURITY DEFINER RPCs
-- ---------------------------------------------------------------------------

-- 7.1 public.provision_self_serve_workspace
CREATE FUNCTION public.provision_self_serve_workspace(
  p_user_id uuid,
  p_pending_signup_id uuid,
  p_client_request_id text,
  p_payload_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_user_email text;
  v_email_confirmed_at timestamptz;
  v_pending public.pending_org_signups%ROWTYPE;
  v_org public.orgs%ROWTYPE;
  v_sample_event_id uuid;
  v_now timestamptz := now();
BEGIN
  IF p_user_id IS NULL OR p_pending_signup_id IS NULL THEN
    RAISE EXCEPTION 'Missing user or pending signup identifier' USING ERRCODE = '22023';
  END IF;

  SELECT u.email, u.email_confirmed_at
  INTO v_user_email, v_email_confirmed_at
  FROM auth.users u
  WHERE u.id = p_user_id;

  IF NOT FOUND OR v_email_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'email_not_confirmed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_pending
  FROM public.pending_org_signups ps
  WHERE ps.id = p_pending_signup_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending signup not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_pending.client_request_id <> p_client_request_id THEN
    RAISE EXCEPTION 'Client request ID mismatch' USING ERRCODE = '22023';
  END IF;

  IF v_pending.payload_hash <> p_payload_hash THEN
    RAISE EXCEPTION 'payload_hash_mismatch' USING ERRCODE = 'P0001';
  END IF;

  IF v_pending.provisioned_org_id IS NOT NULL THEN
    SELECT * INTO v_org FROM public.orgs o WHERE o.id = v_pending.provisioned_org_id;
    RETURN jsonb_build_object(
      'org_id', v_org.id,
      'slug', v_org.slug,
      'has_sample_data', v_org.has_sample_data,
      'replayed', true
    );
  END IF;

  IF v_pending.expires_at <= v_now THEN
    RAISE EXCEPTION 'pending_signup_expired' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.orgs (
    name,
    slug,
    org_type,
    team_size,
    timezone,
    brand_color,
    status,
    has_sample_data,
    broadcast_approved_at,
    daily_broadcast_cap,
    monthly_broadcast_cap
  ) VALUES (
    trim(v_pending.org_name),
    lower(trim(v_pending.slug)),
    v_pending.org_type,
    v_pending.team_size,
    'America/New_York',
    '#5B3E8C',
    'active',
    v_pending.seed_sample_data,
    NULL,
    10,
    250
  )
  RETURNING * INTO v_org;

  INSERT INTO public.org_private_settings (org_id, contact_email)
  VALUES (v_org.id, lower(coalesce(v_user_email, 'hello@tarocampaign.org')));

  INSERT INTO public.memberships (user_id, org_id, role, can_call_time)
  VALUES (p_user_id, v_org.id, 'admin', false);

  -- Seed ONLY events, shifts, and people (no RSVPs/child rows) so sample rows stay is_sample = true until touched.
  IF v_pending.seed_sample_data THEN
    INSERT INTO public.events (
      org_id, title, description, event_type, location_type,
      address_text, address_public, visibility, status, host_name, is_sample
    ) VALUES (
      v_org.id,
      'Sample: Saturday Neighborhood Canvass',
      'Sample event showing how your campaign event page and shifts look. Edit it to keep it, or clear sample data anytime.',
      'canvass',
      'in_person',
      '100 Main St',
      true,
      'public',
      'published',
      'Sample Host',
      true
    )
    RETURNING id INTO v_sample_event_id;

    INSERT INTO public.shifts (
      org_id, event_id, starts_at, ends_at, capacity, status, waitlist_enabled
    ) VALUES (
      v_org.id,
      v_sample_event_id,
      date_trunc('hour', v_now) + interval '7 days',
      date_trunc('hour', v_now) + interval '7 days 2 hours',
      15,
      'active',
      true
    );

    INSERT INTO public.people (
      id, org_id, first_name, last_name, email, phone, notes,
      unsubscribe_key_version, unsubscribe_token_hash, is_sample
    ) VALUES
      (
        gen_random_uuid(),
        v_org.id,
        'Jordan',
        'Sample',
        'sample-jordan-' || replace(v_org.id::text, '-', '') || '@example.invalid',
        '+12025550101',
        'Sample supporter record',
        1,
        'sample_' || encode(pg_catalog.sha256((v_org.id::text || ':jordan')::bytea), 'hex'),
        true
      ),
      (
        gen_random_uuid(),
        v_org.id,
        'Casey',
        'Sample',
        'sample-casey-' || replace(v_org.id::text, '-', '') || '@example.invalid',
        '+12025550102',
        'Sample supporter record',
        1,
        'sample_' || encode(pg_catalog.sha256((v_org.id::text || ':casey')::bytea), 'hex'),
        true
      );
  END IF;

  UPDATE public.pending_org_signups
  SET provisioned_org_id = v_org.id
  WHERE id = v_pending.id;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    v_org.id,
    p_user_id,
    'workspace.provisioned',
    'org',
    v_org.id,
    jsonb_build_object(
      'has_sample_data', v_org.has_sample_data,
      'daily_broadcast_cap', v_org.daily_broadcast_cap
    )
  );

  RETURN jsonb_build_object(
    'org_id', v_org.id,
    'slug', v_org.slug,
    'has_sample_data', v_org.has_sample_data,
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_self_serve_workspace(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_self_serve_workspace(uuid, uuid, text, text)
  TO service_role;

-- 7.2 public.clear_workspace_sample_data
CREATE FUNCTION public.clear_workspace_sample_data(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_deleted_events integer := 0;
  v_deleted_people integer := 0;
  v_kept_events integer := 0;
  v_kept_people integer := 0;
  v_has_remaining boolean := false;
BEGIN
  IF p_org_id IS NULL OR p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Missing org or actor identifier' USING ERRCODE = '22023';
  END IF;

  -- Lock org row first.
  PERFORM 1 FROM public.orgs o WHERE o.id = p_org_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF v_role IS NULL OR v_role NOT IN ('admin', 'organizer') THEN
    RAISE EXCEPTION 'Not authorized to clear sample data' USING ERRCODE = '42501';
  END IF;
  IF v_role = 'admin' AND coalesce(p_actor_aal, 'aal1') <> 'aal2' THEN
    RAISE EXCEPTION 'MFA required' USING ERRCODE = '42501';
  END IF;

  -- Lock candidate sample events and people in deterministic id ASC order.
  PERFORM 1
  FROM public.events e
  WHERE e.org_id = p_org_id AND e.is_sample = true
  ORDER BY e.id ASC
  FOR UPDATE;

  PERFORM 1
  FROM public.people p
  WHERE p.org_id = p_org_id AND p.is_sample = true
  ORDER BY p.id ASC
  FOR UPDATE;

  -- Delete ONLY untouched sample events with zero real references.
  WITH deletable_events AS (
    SELECT e.id
    FROM public.events e
    WHERE e.org_id = p_org_id
      AND e.is_sample = true
      AND NOT EXISTS (SELECT 1 FROM public.rsvps r WHERE r.org_id = p_org_id AND r.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM public.shift_waitlist_entries w WHERE w.org_id = p_org_id AND w.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM public.event_hosts h WHERE h.org_id = p_org_id AND h.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM public.shift_debriefs d WHERE d.org_id = p_org_id AND d.event_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM public.call_sessions cs WHERE cs.org_id = p_org_id AND cs.target_event_id = e.id)
  )
  DELETE FROM public.events e
  USING deletable_events de
  WHERE e.id = de.id AND e.org_id = p_org_id;
  GET DIAGNOSTICS v_deleted_events = ROW_COUNT;

  SELECT count(*)::int INTO v_kept_events
  FROM public.events e
  WHERE e.org_id = p_org_id AND e.is_sample = true;

  -- Delete ONLY untouched sample people with zero real references.
  WITH deletable_people AS (
    SELECT p.id
    FROM public.people p
    WHERE p.org_id = p_org_id
      AND p.is_sample = true
      AND NOT EXISTS (SELECT 1 FROM public.rsvps r WHERE r.org_id = p_org_id AND r.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.shift_waitlist_entries w WHERE w.org_id = p_org_id AND w.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.supporter_activities sa WHERE sa.org_id = p_org_id AND sa.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.call_queue_items cq WHERE cq.org_id = p_org_id AND cq.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.call_results cr WHERE cr.org_id = p_org_id AND cr.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.event_hosts h WHERE h.org_id = p_org_id AND h.person_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM public.person_accounts pa WHERE pa.org_id = p_org_id AND pa.person_id = p.id)
  )
  DELETE FROM public.people p
  USING deletable_people dp
  WHERE p.id = dp.id AND p.org_id = p_org_id;
  GET DIAGNOSTICS v_deleted_people = ROW_COUNT;

  SELECT count(*)::int INTO v_kept_people
  FROM public.people p
  WHERE p.org_id = p_org_id AND p.is_sample = true;

  v_has_remaining := (v_kept_events > 0 OR v_kept_people > 0);
  UPDATE public.orgs
  SET has_sample_data = v_has_remaining
  WHERE id = p_org_id;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'workspace.sample_data_cleared',
    'org',
    p_org_id,
    jsonb_build_object(
      'deleted_events', v_deleted_events,
      'deleted_people', v_deleted_people,
      'kept_events', v_kept_events,
      'kept_people', v_kept_people
    )
  );

  RETURN jsonb_build_object(
    'deleted_events', v_deleted_events,
    'deleted_people', v_deleted_people,
    'kept_events', v_kept_events,
    'kept_people', v_kept_people
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_workspace_sample_data(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_workspace_sample_data(uuid, uuid, text)
  TO service_role;

-- 7.3 public.reserve_email_quota_for_outbox
CREATE FUNCTION public.reserve_email_quota_for_outbox(
  p_org_id uuid,
  p_outbox_id uuid,
  p_email_class text,
  p_now_utc timestamptz DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_global public.email_quota_global%ROWTYPE;
  v_org public.orgs%ROWTYPE;
  v_existing public.email_quota_reservations%ROWTYPE;
  v_day date;
  v_month date;
  v_total_day integer := 0;
  v_broadcast_day integer := 0;
  v_total_month integer := 0;
  v_org_broadcast_day integer := 0;
  v_org_broadcast_month integer := 0;
  v_reservation_id uuid;
BEGIN
  IF p_outbox_id IS NULL OR p_email_class NOT IN ('transactional', 'broadcast', 'invite', 'support') THEN
    RAISE EXCEPTION 'Invalid quota reservation parameters' USING ERRCODE = '22023';
  END IF;

  -- Strict lock order: email_quota_global -> orgs -> email_outbox -> email_quota_reservations
  SELECT * INTO v_global
  FROM public.email_quota_global g
  WHERE g.id = 1
  FOR UPDATE;

  IF p_org_id IS NOT NULL THEN
    SELECT * INTO v_org
    FROM public.orgs o
    WHERE o.id = p_org_id
    FOR UPDATE;
  END IF;

  PERFORM 1
  FROM public.email_outbox eo
  WHERE eo.id = p_outbox_id
  FOR UPDATE;

  SELECT * INTO v_existing
  FROM public.email_quota_reservations r
  WHERE r.outbox_id = p_outbox_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status IN ('reserved', 'sent') THEN
      RETURN jsonb_build_object(
        'allowed', true,
        'reservation_id', v_existing.id,
        'replayed', true,
        'reason', NULL
      );
    END IF;
    RETURN jsonb_build_object(
      'allowed', false,
      'reservation_id', NULL,
      'replayed', false,
      'reason', 'reservation_released'
    );
  END IF;

  v_day := (coalesce(p_now_utc, now()) AT TIME ZONE 'UTC')::date;
  v_month := date_trunc('month', coalesce(p_now_utc, now()) AT TIME ZONE 'UTC')::date;

  SELECT
    count(*)::int,
    count(*) FILTER (WHERE r.email_class = 'broadcast')::int
  INTO v_total_day, v_broadcast_day
  FROM public.email_quota_reservations r
  WHERE r.quota_day_utc = v_day
    AND r.status IN ('reserved', 'sent');

  SELECT count(*)::int INTO v_total_month
  FROM public.email_quota_reservations r
  WHERE r.quota_month_utc = v_month
    AND r.status IN ('reserved', 'sent');

  IF v_total_day >= v_global.global_daily_cap THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reservation_id', NULL,
      'replayed', false,
      'reason', 'global_daily_cap'
    );
  END IF;

  IF v_total_month >= v_global.global_monthly_cap THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reservation_id', NULL,
      'replayed', false,
      'reason', 'global_monthly_cap'
    );
  END IF;

  IF p_email_class = 'broadcast' THEN
    -- Protect transactional reserve: broadcast pool cannot exceed broadcast_daily_pool AND must leave transactional_reserve intact.
    IF v_broadcast_day >= v_global.broadcast_daily_pool
       OR v_total_day >= (v_global.global_daily_cap - v_global.transactional_reserve) THEN
      RETURN jsonb_build_object(
        'allowed', false,
        'reservation_id', NULL,
        'replayed', false,
        'reason', 'broadcast_daily_pool_exhausted'
      );
    END IF;

    IF p_org_id IS NOT NULL AND v_org.id IS NOT NULL THEN
      SELECT count(*)::int INTO v_org_broadcast_day
      FROM public.email_quota_reservations r
      WHERE r.org_id = p_org_id
        AND r.quota_day_utc = v_day
        AND r.email_class = 'broadcast'
        AND r.status IN ('reserved', 'sent');

      IF v_org_broadcast_day >= v_org.daily_broadcast_cap THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'reservation_id', NULL,
          'replayed', false,
          'reason', 'org_daily_broadcast_cap'
        );
      END IF;

      SELECT count(*)::int INTO v_org_broadcast_month
      FROM public.email_quota_reservations r
      WHERE r.org_id = p_org_id
        AND r.quota_month_utc = v_month
        AND r.email_class = 'broadcast'
        AND r.status IN ('reserved', 'sent');

      IF v_org_broadcast_month >= v_org.monthly_broadcast_cap THEN
        RETURN jsonb_build_object(
          'allowed', false,
          'reservation_id', NULL,
          'replayed', false,
          'reason', 'org_monthly_broadcast_cap'
        );
      END IF;
    END IF;
  END IF;

  INSERT INTO public.email_quota_reservations (
    org_id, outbox_id, email_class, quota_day_utc, quota_month_utc, status
  ) VALUES (
    p_org_id, p_outbox_id, p_email_class, v_day, v_month, 'reserved'
  )
  RETURNING id INTO v_reservation_id;

  RETURN jsonb_build_object(
    'allowed', true,
    'reservation_id', v_reservation_id,
    'replayed', false,
    'reason', NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_email_quota_for_outbox(uuid, uuid, text, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_email_quota_for_outbox(uuid, uuid, text, timestamptz)
  TO service_role;

-- 7.4 public.finalize_email_quota_reservation
CREATE FUNCTION public.finalize_email_quota_reservation(
  p_outbox_id uuid,
  p_outcome text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_res public.email_quota_reservations%ROWTYPE;
  v_attempts smallint := 0;
  v_has_outbox boolean := false;
BEGIN
  IF p_outbox_id IS NULL OR p_outcome NOT IN ('sent', 'released', 'unknown') THEN
    RAISE EXCEPTION 'Invalid quota finalization parameters' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.email_quota_global g WHERE g.id = 1 FOR UPDATE;

  SELECT eo.attempt_count INTO v_attempts
  FROM public.email_outbox eo
  WHERE eo.id = p_outbox_id
  FOR UPDATE;
  v_has_outbox := FOUND;

  SELECT * INTO v_res
  FROM public.email_quota_reservations r
  WHERE r.outbox_id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false, 'status', NULL, 'released', false);
  END IF;

  IF p_outcome = 'sent' THEN
    UPDATE public.email_quota_reservations
    SET status = 'sent'
    WHERE id = v_res.id AND status = 'reserved';

    RETURN jsonb_build_object('found', true, 'status', 'sent', 'released', false);
  END IF;

  IF p_outcome = 'unknown' THEN
    -- Unknown provider outcomes remain charged.
    UPDATE public.email_quota_reservations
    SET status = 'sent'
    WHERE id = v_res.id AND status = 'reserved';

    RETURN jsonb_build_object('found', true, 'status', 'sent', 'released', false);
  END IF;

  -- p_outcome = 'released': allow ONLY on reserved, never-attempted sends.
  IF v_res.status = 'reserved' AND (NOT v_has_outbox OR coalesce(v_attempts, 0) = 0) THEN
    UPDATE public.email_quota_reservations
    SET status = 'released'
    WHERE id = v_res.id;

    RETURN jsonb_build_object('found', true, 'status', 'released', 'released', true);
  END IF;

  RETURN jsonb_build_object('found', true, 'status', v_res.status, 'released', false);
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_email_quota_reservation(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_email_quota_reservation(uuid, text)
  TO service_role;

-- 7.5 public.transition_workspace_lifecycle
CREATE FUNCTION public.transition_workspace_lifecycle(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_target_state text,
  p_typed_slug text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_org public.orgs%ROWTYPE;
  v_is_platform_admin boolean := false;
  v_is_org_admin boolean := false;
  v_cancelled_outbox_ids uuid[] := '{}'::uuid[];
  v_never_attempted_ids uuid[] := '{}'::uuid[];
  v_cancelled_outbox_count integer := 0;
  v_released_quota_count integer := 0;
  v_revoked_hosts_count integer := 0;
  v_now timestamptz := now();
BEGIN
  IF p_org_id IS NULL OR p_actor_user_id IS NULL
     OR p_target_state NOT IN ('active', 'paused', 'suspended', 'deleted') THEN
    RAISE EXCEPTION 'Invalid lifecycle transition parameters' USING ERRCODE = '22023';
  END IF;

  IF coalesce(p_actor_aal, 'aal1') <> 'aal2' THEN
    RAISE EXCEPTION 'MFA required for workspace lifecycle changes' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_actor_user_id
  ) INTO v_is_platform_admin;

  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id AND m.role = 'admin'
  ) INTO v_is_org_admin;

  -- Lock order: email_quota_global -> orgs
  PERFORM 1 FROM public.email_quota_global g WHERE g.id = 1 FOR UPDATE;

  SELECT * INTO v_org
  FROM public.orgs o
  WHERE o.id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_target_state = 'suspended' AND NOT v_is_platform_admin THEN
    RAISE EXCEPTION 'Only platform admins can suspend workspaces' USING ERRCODE = '42501';
  ELSIF p_target_state = 'deleted' THEN
    IF NOT v_is_org_admin THEN
      RAISE EXCEPTION 'Only workspace admins can delete a workspace' USING ERRCODE = '42501';
    END IF;
    IF lower(trim(coalesce(p_typed_slug, ''))) <> v_org.slug THEN
      RAISE EXCEPTION 'typed_slug_mismatch' USING ERRCODE = '22023';
    END IF;
  ELSIF p_target_state IN ('active', 'paused') AND NOT (v_is_org_admin OR v_is_platform_admin) THEN
    RAISE EXCEPTION 'Not authorized to change workspace lifecycle' USING ERRCODE = '42501';
  END IF;

  IF p_target_state = 'active' THEN
    UPDATE public.orgs
    SET status = 'active',
        paused_at = NULL,
        suspended_at = NULL,
        deleted_at = NULL,
        purge_after = NULL
    WHERE id = p_org_id;
  ELSIF p_target_state = 'paused' THEN
    UPDATE public.orgs
    SET status = 'paused',
        paused_at = coalesce(paused_at, v_now),
        deleted_at = NULL,
        purge_after = NULL
    WHERE id = p_org_id;
  ELSIF p_target_state = 'suspended' THEN
    UPDATE public.orgs
    SET status = 'suspended',
        suspended_at = coalesce(suspended_at, v_now),
        deleted_at = NULL,
        purge_after = NULL
    WHERE id = p_org_id;
  ELSIF p_target_state = 'deleted' THEN
    UPDATE public.orgs
    SET status = 'deleted',
        paused_at = NULL,
        deleted_at = coalesce(deleted_at, v_now),
        purge_after = coalesce(purge_after, v_now + interval '30 days')
    WHERE id = p_org_id;
  END IF;

  IF p_target_state IN ('paused', 'suspended', 'deleted') THEN
    UPDATE public.broadcast_emails
    SET status = 'cancelled',
        updated_at = v_now
    WHERE org_id = p_org_id
      AND status IN ('queued', 'sending');

    UPDATE public.broadcast_sends
    SET status = 'cancelled'
    WHERE org_id = p_org_id
      AND status = 'pending';

    -- Cancel queued non-rsvp_cancelled outbox rows and collect never-attempted IDs for quota release.
    WITH cancelled AS (
      UPDATE public.email_outbox eo
      SET status = 'cancelled'
      WHERE eo.org_id = p_org_id
        AND eo.status IN ('pending', 'failed')
        AND eo.kind <> 'rsvp_cancelled'
      RETURNING eo.id, eo.attempt_count
    )
    SELECT
      coalesce(array_agg(c.id), '{}'::uuid[]),
      coalesce(array_agg(c.id) FILTER (WHERE c.attempt_count = 0), '{}'::uuid[]),
      count(*)::int
    INTO v_cancelled_outbox_ids, v_never_attempted_ids, v_cancelled_outbox_count
    FROM cancelled c;

    IF cardinality(v_never_attempted_ids) > 0 THEN
      UPDATE public.email_quota_reservations r
      SET status = 'released'
      WHERE r.org_id = p_org_id
        AND r.outbox_id = ANY(v_never_attempted_ids)
        AND r.status = 'reserved';
      GET DIAGNOSTICS v_released_quota_count = ROW_COUNT;
    END IF;

    UPDATE public.event_hosts
    SET revoked_at = v_now
    WHERE org_id = p_org_id
      AND revoked_at IS NULL;
    GET DIAGNOSTICS v_revoked_hosts_count = ROW_COUNT;

    UPDATE public.call_queue_items
    SET status = 'pending',
        leased_by = NULL,
        lease_expires_at = NULL
    WHERE org_id = p_org_id
      AND status = 'leased';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'workspace.lifecycle_changed',
    'org',
    p_org_id,
    jsonb_build_object(
      'from_status', v_org.status,
      'to_status', p_target_state,
      'cancelled_outbox_count', v_cancelled_outbox_count,
      'released_quota_count', v_released_quota_count,
      'revoked_hosts_count', v_revoked_hosts_count
    )
  );

  RETURN jsonb_build_object(
    'org_id', p_org_id,
    'status', p_target_state,
    'cancelled_outbox_count', v_cancelled_outbox_count,
    'released_quota_count', v_released_quota_count,
    'revoked_hosts_count', v_revoked_hosts_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.transition_workspace_lifecycle(uuid, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_workspace_lifecycle(uuid, uuid, text, text, text)
  TO service_role;

-- 7.6 public.end_calling_session
CREATE FUNCTION public.end_calling_session(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_id uuid,
  p_status text DEFAULT 'completed'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_session public.call_sessions%ROWTYPE;
  v_released_count integer := 0;
  v_total_calls integer := 0;
  v_answered_count integer := 0;
  v_rsvp_count integer := 0;
  v_pledges_cents bigint := NULL;
  v_can_financial boolean := false;
  v_replayed boolean := false;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('paused', 'completed') THEN
    RAISE EXCEPTION 'Invalid session end status' USING ERRCODE = '22023';
  END IF;

  -- Lock order: call_sessions -> people (id ASC) -> call_queue_items (id ASC)
  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = p_session_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call session not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, false, false
  );

  v_can_financial := private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal);

  IF v_session.status = 'completed' THEN
    v_replayed := true;
  ELSE
    PERFORM 1
    FROM public.people p
    WHERE p.org_id = p_org_id
      AND p.id IN (
        SELECT cq.person_id
        FROM public.call_queue_items cq
        WHERE cq.org_id = p_org_id AND cq.session_id = p_session_id
      )
    ORDER BY p.id ASC
    FOR UPDATE;

    WITH locked_leases AS (
      SELECT cq.id
      FROM public.call_queue_items cq
      WHERE cq.org_id = p_org_id
        AND cq.session_id = p_session_id
        AND cq.status = 'leased'
      ORDER BY cq.id ASC
      FOR UPDATE
    )
    UPDATE public.call_queue_items cq
    SET status = 'pending',
        leased_by = NULL,
        lease_expires_at = NULL
    FROM locked_leases ll
    WHERE cq.id = ll.id;
    GET DIAGNOSTICS v_released_count = ROW_COUNT;

    UPDATE public.call_sessions
    SET status = p_status,
        closed_at = CASE WHEN p_status = 'completed' THEN coalesce(closed_at, now()) ELSE NULL END
    WHERE id = p_session_id AND org_id = p_org_id
    RETURNING * INTO v_session;

    INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
    VALUES (
      p_org_id,
      p_actor_user_id,
      'call_session.ended',
      'call_session',
      p_session_id,
      jsonb_build_object(
        'status', v_session.status,
        'released_leases_count', v_released_count
      )
    );
  END IF;

  SELECT
    count(*)::int,
    count(*) FILTER (WHERE cr.disposition LIKE 'answered_%')::int,
    count(*) FILTER (WHERE cr.rsvp_shift_id IS NOT NULL)::int
  INTO v_total_calls, v_answered_count, v_rsvp_count
  FROM public.call_results cr
  WHERE cr.org_id = p_org_id AND cr.session_id = p_session_id;

  IF v_can_financial AND v_session.session_type = 'call_time' THEN
    SELECT coalesce(sum(cr.pledge_amount_cents), 0)::bigint
    INTO v_pledges_cents
    FROM public.call_results cr
    WHERE cr.org_id = p_org_id AND cr.session_id = p_session_id;
  END IF;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'status', v_session.status,
    'closed_at', v_session.closed_at,
    'released_leases_count', v_released_count,
    'total_calls', v_total_calls,
    'answered_count', v_answered_count,
    'rsvp_count', v_rsvp_count,
    'pledges_cents', v_pledges_cents,
    'replayed', v_replayed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.end_calling_session(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.end_calling_session(uuid, uuid, text, uuid, text)
  TO service_role;

-- 7.7 public.create_call_session (DROP old 9-arg overload first — ZERO overloads)
DROP FUNCTION IF EXISTS public.create_call_session(uuid, uuid, text, text, text, uuid, uuid, uuid, smallint);

CREATE FUNCTION public.create_call_session(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_type text,
  p_title text,
  p_script_id uuid DEFAULT NULL,
  p_source_segment_id uuid DEFAULT NULL,
  p_target_event_id uuid DEFAULT NULL,
  p_max_attempts smallint DEFAULT 3,
  p_client_request_id text DEFAULT NULL,
  p_enqueue_on_create boolean DEFAULT false,
  p_max_queue_size integer DEFAULT 1000,
  p_person_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_session public.call_sessions;
  v_script public.call_scripts;
  v_seg public.saved_segments;
  v_enqueued integer := 0;
  v_skipped_dnc integer := 0;
  v_skipped_bad_phone integer := 0;
  v_skipped_no_phone integer := 0;
  v_skipped_sample integer := 0;
  v_eligible_count integer := 0;
  v_max_q integer;
BEGIN
  IF p_session_type IS NULL OR p_session_type NOT IN ('volunteer_recruitment', 'call_time') THEN
    RAISE EXCEPTION 'Invalid session_type' USING ERRCODE = '22023';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, p_session_type, true, false
  );

  -- Idempotent replay on (org_id, client_request_id).
  IF p_client_request_id IS NOT NULL AND char_length(trim(p_client_request_id)) > 0 THEN
    SELECT * INTO v_session
    FROM public.call_sessions cs
    WHERE cs.org_id = p_org_id
      AND cs.client_request_id = trim(p_client_request_id);

    IF FOUND THEN
      SELECT count(*)::int INTO v_enqueued
      FROM public.call_queue_items cq
      WHERE cq.org_id = p_org_id AND cq.session_id = v_session.id;

      RETURN to_jsonb(v_session) || jsonb_build_object(
        'session_id', v_session.id,
        'enqueued_count', v_enqueued,
        'skip_reasons', jsonb_build_object(
          'dnc', 0,
          'bad_phone', 0,
          'no_phone', 0,
          'sample', 0
        ),
        'replayed', true
      );
    END IF;
  END IF;

  IF p_title IS NULL OR length(trim(p_title)) < 1 OR length(trim(p_title)) > 140 THEN
    RAISE EXCEPTION 'Invalid session title' USING ERRCODE = '22023';
  END IF;

  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 10 THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 10' USING ERRCODE = '22023';
  END IF;

  v_max_q := LEAST(GREATEST(coalesce(p_max_queue_size, 1000), 1), 1000);

  IF p_script_id IS NOT NULL THEN
    SELECT * INTO v_script
    FROM public.call_scripts cs
    WHERE cs.id = p_script_id AND cs.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Call script not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_script.script_type <> p_session_type THEN
      RAISE EXCEPTION 'Script type does not match session type' USING ERRCODE = '22023';
    END IF;
    IF v_script.status <> 'active' THEN
      RAISE EXCEPTION 'Archived scripts cannot be attached to a new session' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_target_event_id IS NOT NULL THEN
    IF p_session_type <> 'volunteer_recruitment' THEN
      RAISE EXCEPTION 'target_event_id is only allowed for volunteer_recruitment sessions'
        USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = p_target_event_id AND e.org_id = p_org_id
    ) THEN
      RAISE EXCEPTION 'Target event not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_source_segment_id IS NOT NULL THEN
    SELECT * INTO v_seg
    FROM public.saved_segments ss
    WHERE ss.id = p_source_segment_id AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    IF p_session_type = 'volunteer_recruitment' AND v_seg.requires_financial_access THEN
      RAISE EXCEPTION 'Financial segments cannot be used for volunteer recruitment sessions'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Evaluate candidates in-transaction BEFORE inserting session when p_enqueue_on_create = true (all-or-nothing max_queue_size).
  IF coalesce(p_enqueue_on_create, false) THEN
    CREATE TEMP TABLE IF NOT EXISTS _c3c_cs_ids (
      person_id uuid PRIMARY KEY
    ) ON COMMIT DROP;
    TRUNCATE _c3c_cs_ids;

    IF p_source_segment_id IS NOT NULL THEN
      INSERT INTO _c3c_cs_ids (person_id)
      SELECT seg.person_id
      FROM private.segment_matching_people(
        p_org_id,
        v_seg.filter_spec,
        (p_session_type = 'call_time'),
        false
      ) seg
      ON CONFLICT (person_id) DO NOTHING;
    END IF;

    IF p_person_ids IS NOT NULL AND cardinality(p_person_ids) > 0 THEN
      INSERT INTO _c3c_cs_ids (person_id)
      SELECT DISTINCT u.pid
      FROM unnest(p_person_ids) AS u(pid)
      WHERE u.pid IS NOT NULL
      ON CONFLICT (person_id) DO NOTHING;
    END IF;

    SELECT
      count(*) FILTER (WHERE p.is_sample)::int,
      count(*) FILTER (WHERE NOT p.is_sample AND (p.do_not_contact OR p.do_not_call))::int,
      count(*) FILTER (WHERE NOT p.is_sample AND NOT (p.do_not_contact OR p.do_not_call) AND p.bad_phone)::int,
      count(*) FILTER (WHERE NOT p.is_sample AND NOT (p.do_not_contact OR p.do_not_call) AND NOT p.bad_phone AND (p.phone IS NULL OR btrim(p.phone) = ''))::int,
      count(*) FILTER (WHERE NOT p.is_sample AND NOT (p.do_not_contact OR p.do_not_call) AND NOT p.bad_phone AND p.phone IS NOT NULL AND btrim(p.phone) <> '')::int
    INTO v_skipped_sample, v_skipped_dnc, v_skipped_bad_phone, v_skipped_no_phone, v_eligible_count
    FROM _c3c_cs_ids cid
    INNER JOIN public.people p ON p.id = cid.person_id AND p.org_id = p_org_id;

    IF v_eligible_count > v_max_q THEN
      RAISE EXCEPTION 'max_queue_size_exceeded' USING ERRCODE = '22023';
    END IF;
  END IF;

  INSERT INTO public.call_sessions (
    org_id, session_type, title, script_id, source_segment_id, target_event_id,
    status, max_attempts, created_by, closed_at, client_request_id
  ) VALUES (
    p_org_id, p_session_type, trim(p_title), p_script_id, p_source_segment_id, p_target_event_id,
    'active', p_max_attempts, p_actor_user_id, NULL, nullif(trim(p_client_request_id), '')
  )
  RETURNING * INTO v_session;

  IF coalesce(p_enqueue_on_create, false) AND v_eligible_count > 0 THEN
    INSERT INTO public.call_queue_items (org_id, session_id, session_type, person_id, status)
    SELECT p_org_id, v_session.id, p_session_type, p.id, 'pending'
    FROM _c3c_cs_ids cid
    INNER JOIN public.people p ON p.id = cid.person_id AND p.org_id = p_org_id
    WHERE NOT p.is_sample
      AND NOT (p.do_not_contact OR p.do_not_call)
      AND NOT p.bad_phone
      AND p.phone IS NOT NULL
      AND btrim(p.phone) <> ''
    ORDER BY p.created_at ASC, p.id ASC
    ON CONFLICT (session_id, person_id) DO NOTHING;
    GET DIAGNOSTICS v_enqueued = ROW_COUNT;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'call_session.created',
    'call_session',
    v_session.id,
    jsonb_build_object(
      'session_type', v_session.session_type,
      'has_script', v_session.script_id IS NOT NULL,
      'has_source_segment', v_session.source_segment_id IS NOT NULL,
      'has_target_event', v_session.target_event_id IS NOT NULL,
      'enqueued_count', v_enqueued
    )
  );

  RETURN to_jsonb(v_session) || jsonb_build_object(
    'session_id', v_session.id,
    'enqueued_count', v_enqueued,
    'skip_reasons', jsonb_build_object(
      'dnc', v_skipped_dnc,
      'bad_phone', v_skipped_bad_phone,
      'no_phone', v_skipped_no_phone,
      'sample', v_skipped_sample
    ),
    'replayed', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_call_session(uuid, uuid, text, text, text, uuid, uuid, uuid, smallint, text, boolean, integer, uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_call_session(uuid, uuid, text, text, text, uuid, uuid, uuid, smallint, text, boolean, integer, uuid[])
  TO service_role;
