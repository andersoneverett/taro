-- Batch A Migration: Win Plan Settings, Field Log, Event Deletion Trigger, RLS & RPCs
-- Governing spec: docs/batch-a-win-plan-field-log-spec.md (v1.4) & AGENTS.md

-- ---------------------------------------------------------------------------
-- 1. public.win_plan_settings
-- ---------------------------------------------------------------------------
CREATE TABLE public.win_plan_settings (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  election_date date NOT NULL,
  campaign_start_date date,
  registered_voters integer NOT NULL DEFAULT 50000 CHECK (registered_voters > 0),
  expected_turnout_pct numeric(5,4) NOT NULL DEFAULT 0.3000
    CHECK (expected_turnout_pct > 0 AND expected_turnout_pct <= 1),
  win_threshold_pct numeric(5,4) NOT NULL DEFAULT 0.5200
    CHECK (win_threshold_pct > 0 AND win_threshold_pct <= 1),
  baseline_support_pct numeric(5,4) NOT NULL DEFAULT 0.4200
    CHECK (baseline_support_pct >= 0 AND baseline_support_pct <= 1),
  target_contact_rate numeric(5,4) NOT NULL DEFAULT 0.2200
    CHECK (target_contact_rate > 0 AND target_contact_rate <= 1),
  target_support_id_rate numeric(5,4) NOT NULL DEFAULT 0.3500
    CHECK (target_support_id_rate > 0 AND target_support_id_rate <= 1),
  target_contacts_per_shift numeric(7,2) NOT NULL DEFAULT 20.00
    CHECK (target_contacts_per_shift > 0),
  support_id_buffer numeric(5,3) NOT NULL DEFAULT 1.150
    CHECK (support_id_buffer >= 1.000 AND support_id_buffer <= 3.000),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT win_plan_campaign_start_lte_election
    CHECK (campaign_start_date IS NULL OR campaign_start_date <= election_date)
);

CREATE TRIGGER trg_win_plan_settings_updated_at
  BEFORE UPDATE ON public.win_plan_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. public.field_log
-- ---------------------------------------------------------------------------
CREATE TABLE public.field_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  logged_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  event_id uuid,
  shift_id uuid,
  activity_date date NOT NULL,
  activity_type text NOT NULL CHECK (
    activity_type IN ('canvass', 'phonebank', 'textbank', 'other')
  ),
  volunteers_attended integer NOT NULL DEFAULT 0 CHECK (volunteers_attended >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  contacts integer NOT NULL DEFAULT 0 CHECK (contacts >= 0),
  support_ids integer NOT NULL DEFAULT 0 CHECK (support_ids >= 0),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_log_contacts_lte_attempts CHECK (contacts <= attempts),
  CONSTRAINT field_log_support_lte_contacts CHECK (support_ids <= contacts),
  CONSTRAINT field_log_shift_requires_event CHECK (shift_id IS NULL OR event_id IS NOT NULL),
  FOREIGN KEY (event_id, org_id)
    REFERENCES public.events(id, org_id) ON DELETE SET NULL (event_id),
  FOREIGN KEY (shift_id, event_id, org_id)
    REFERENCES public.shifts(id, event_id, org_id) ON DELETE SET NULL (shift_id),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX field_log_org_date_idx
  ON public.field_log (org_id, activity_date DESC, created_at DESC, id DESC);

CREATE INDEX field_log_org_event_idx
  ON public.field_log (org_id, event_id)
  WHERE event_id IS NOT NULL;

CREATE INDEX field_log_shift_event_org_idx
  ON public.field_log (shift_id, event_id, org_id)
  WHERE shift_id IS NOT NULL;

CREATE TRIGGER trg_field_log_updated_at
  BEFORE UPDATE ON public.field_log
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Event Deletion Trigger (preserves field_log_shift_requires_event)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.clear_field_log_links_on_event_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.field_log
  SET event_id = NULL,
      shift_id = NULL
  WHERE org_id = OLD.org_id
    AND event_id = OLD.id;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.clear_field_log_links_on_event_delete()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_events_clear_field_log_links
  BEFORE DELETE ON public.events
  FOR EACH ROW
  EXECUTE FUNCTION private.clear_field_log_links_on_event_delete();

-- ---------------------------------------------------------------------------
-- 4. RLS & Explicit Grants
-- ---------------------------------------------------------------------------
ALTER TABLE public.win_plan_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.win_plan_settings, public.field_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.win_plan_settings, public.field_log TO service_role;
GRANT SELECT ON public.win_plan_settings, public.field_log TO authenticated;

CREATE POLICY win_plan_settings_select_authenticated
  ON public.win_plan_settings
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY field_log_select_authenticated
  ON public.field_log
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- ---------------------------------------------------------------------------
-- 5. RPC 1: public.get_win_plan_aggregates(p_org_id, p_actor_user_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_win_plan_aggregates(
  p_org_id uuid,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_timezone text;
  v_today date;
  v_campaign_start date;
  v_can_see_captain_names boolean := false;
  v_totals jsonb;
  v_calibration jsonb;
  v_rolling jsonb;
  v_underfilled jsonb;
  v_captain_count integer := 0;
  v_captains jsonb := '[]'::jsonb;
BEGIN
  SELECT o.timezone INTO v_timezone
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  v_today := (now() AT TIME ZONE v_timezone)::date;

  SELECT w.campaign_start_date INTO v_campaign_start
  FROM public.win_plan_settings w
  WHERE w.org_id = p_org_id;

  v_can_see_captain_names := EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_actor_user_id
  ) OR EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = p_actor_user_id
      AND m.role = 'admin'
  );

  -- Totals (all activity types, filtered by campaign_start_date when set)
  SELECT jsonb_build_object(
    'volunteers_attended', COALESCE(SUM(fl.volunteers_attended), 0)::integer,
    'attempts', COALESCE(SUM(fl.attempts), 0)::integer,
    'contacts', COALESCE(SUM(fl.contacts), 0)::integer,
    'support_ids', COALESCE(SUM(fl.support_ids), 0)::integer
  )
  INTO v_totals
  FROM public.field_log fl
  WHERE fl.org_id = p_org_id
    AND (v_campaign_start IS NULL OR fl.activity_date >= v_campaign_start);

  -- Calibration totals (excludes activity_type = 'other', filtered by campaign_start_date when set)
  SELECT jsonb_build_object(
    'attempts', COALESCE(SUM(fl.attempts), 0)::integer,
    'contacts', COALESCE(SUM(fl.contacts), 0)::integer,
    'support_ids', COALESCE(SUM(fl.support_ids), 0)::integer,
    'contacts_with_volunteers', COALESCE(SUM(fl.contacts) FILTER (WHERE fl.volunteers_attended > 0), 0)::integer,
    'volunteers_with_positive', COALESCE(SUM(fl.volunteers_attended) FILTER (WHERE fl.volunteers_attended > 0), 0)::integer
  )
  INTO v_calibration
  FROM public.field_log fl
  WHERE fl.org_id = p_org_id
    AND fl.activity_type <> 'other'
    AND (v_campaign_start IS NULL OR fl.activity_date >= v_campaign_start);

  -- Rolling 14-day pace (inclusive [v_today - 13, v_today], filtered by campaign_start_date when set)
  SELECT jsonb_build_object(
    'contacts', COALESCE(SUM(fl.contacts), 0)::integer,
    'support_ids', COALESCE(SUM(fl.support_ids), 0)::integer,
    'volunteers_attended_for_pace', COALESCE(SUM(fl.volunteers_attended) FILTER (WHERE fl.activity_type <> 'other'), 0)::integer
  )
  INTO v_rolling
  FROM public.field_log fl
  WHERE fl.org_id = p_org_id
    AND fl.activity_date BETWEEN (v_today - 13) AND v_today
    AND (v_campaign_start IS NULL OR fl.activity_date >= v_campaign_start);

  -- Underfilled shifts: published events (public or unlisted), active shifts starting in next 72h,
  -- capacity > 0, taken_spots (confirmed + attended ONLY, excluding no_show) < 50% of capacity.
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'shift_id', u.shift_id,
        'event_id', u.event_id,
        'event_title', u.event_title,
        'starts_at', u.starts_at,
        'ends_at', u.ends_at,
        'capacity', u.capacity,
        'taken_spots', u.taken_spots
      )
      ORDER BY u.starts_at ASC, u.shift_id ASC
    ),
    '[]'::jsonb
  )
  INTO v_underfilled
  FROM (
    SELECT
      s.id AS shift_id,
      s.event_id,
      e.title AS event_title,
      s.starts_at,
      s.ends_at,
      s.capacity,
      COUNT(r.id) FILTER (WHERE r.status IN ('confirmed', 'attended'))::integer AS taken_spots
    FROM public.shifts s
    INNER JOIN public.events e
      ON e.id = s.event_id
     AND e.org_id = s.org_id
    LEFT JOIN public.rsvps r
      ON r.shift_id = s.id
     AND r.event_id = s.event_id
     AND r.org_id = s.org_id
    WHERE s.org_id = p_org_id
      AND e.status = 'published'
      AND s.status = 'active'
      AND s.starts_at >= now()
      AND s.starts_at <= now() + interval '72 hours'
      AND s.capacity IS NOT NULL
      AND s.capacity > 0
    GROUP BY s.id, s.event_id, e.title, s.starts_at, s.ends_at, s.capacity
    HAVING (COUNT(r.id) FILTER (WHERE r.status IN ('confirmed', 'attended')))::numeric / s.capacity < 0.5
  ) u;

  -- Captain candidates: all-time across cycles, COUNT(DISTINCT shift_id) >= 2 attended.
  SELECT COUNT(*)::integer
  INTO v_captain_count
  FROM (
    SELECT r.person_id
    FROM public.rsvps r
    WHERE r.org_id = p_org_id
      AND r.status = 'attended'
      AND r.shift_id IS NOT NULL
    GROUP BY r.person_id
    HAVING COUNT(DISTINCT r.shift_id) >= 2
  ) cc;

  IF v_can_see_captain_names THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'person_id', c.person_id,
          'first_name', c.first_name,
          'last_name', c.last_name,
          'attended_shift_count', c.attended_shift_count
        )
        ORDER BY c.attended_shift_count DESC, c.last_name ASC, c.first_name ASC
      ),
      '[]'::jsonb
    )
    INTO v_captains
    FROM (
      SELECT
        p.id AS person_id,
        p.first_name,
        p.last_name,
        COUNT(DISTINCT r.shift_id)::integer AS attended_shift_count
      FROM public.rsvps r
      INNER JOIN public.people p
        ON p.id = r.person_id
       AND p.org_id = r.org_id
      WHERE r.org_id = p_org_id
        AND r.status = 'attended'
        AND r.shift_id IS NOT NULL
      GROUP BY p.id, p.first_name, p.last_name
      HAVING COUNT(DISTINCT r.shift_id) >= 2
      ORDER BY COUNT(DISTINCT r.shift_id) DESC, p.last_name ASC, p.first_name ASC
      LIMIT 20
    ) c;
  END IF;

  RETURN jsonb_build_object(
    'today_date', v_today::text,
    'totals', v_totals,
    'calibration_totals', v_calibration,
    'rolling_14d', v_rolling,
    'underfilled_shifts', v_underfilled,
    'captain_candidate_count', v_captain_count,
    'captain_candidates', v_captains
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_win_plan_aggregates(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_win_plan_aggregates(uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. RPC 2: public.upsert_win_plan_settings(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_win_plan_settings(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_election_date date,
  p_campaign_start_date date,
  p_registered_voters integer,
  p_expected_turnout_pct numeric,
  p_win_threshold_pct numeric,
  p_baseline_support_pct numeric,
  p_target_contact_rate numeric,
  p_target_support_id_rate numeric,
  p_target_contacts_per_shift numeric,
  p_support_id_buffer numeric
)
RETURNS public.win_plan_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_actor_role text;
  v_row public.win_plan_settings%ROWTYPE;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Actor user is required'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Verify actor in SQL: org admin OR platform_admin (onboarding without membership).
  IF EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = p_actor_user_id
      AND m.role = 'admin'
  ) THEN
    v_actor_role := 'admin';
  ELSIF EXISTS (
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_actor_user_id
  ) THEN
    v_actor_role := 'platform_admin';
  ELSE
    RAISE EXCEPTION 'Admin or platform operator role required to edit Win Plan settings'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'org_suspended: Organization is suspended and read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.win_plan_settings (
    org_id,
    election_date,
    campaign_start_date,
    registered_voters,
    expected_turnout_pct,
    win_threshold_pct,
    baseline_support_pct,
    target_contact_rate,
    target_support_id_rate,
    target_contacts_per_shift,
    support_id_buffer,
    updated_by
  ) VALUES (
    p_org_id,
    p_election_date,
    p_campaign_start_date,
    p_registered_voters,
    p_expected_turnout_pct,
    p_win_threshold_pct,
    p_baseline_support_pct,
    p_target_contact_rate,
    p_target_support_id_rate,
    p_target_contacts_per_shift,
    p_support_id_buffer,
    p_actor_user_id
  )
  ON CONFLICT (org_id) DO UPDATE SET
    election_date = EXCLUDED.election_date,
    campaign_start_date = EXCLUDED.campaign_start_date,
    registered_voters = EXCLUDED.registered_voters,
    expected_turnout_pct = EXCLUDED.expected_turnout_pct,
    win_threshold_pct = EXCLUDED.win_threshold_pct,
    baseline_support_pct = EXCLUDED.baseline_support_pct,
    target_contact_rate = EXCLUDED.target_contact_rate,
    target_support_id_rate = EXCLUDED.target_support_id_rate,
    target_contacts_per_shift = EXCLUDED.target_contacts_per_shift,
    support_id_buffer = EXCLUDED.support_id_buffer,
    updated_by = EXCLUDED.updated_by
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'win_plan.updated',
    'win_plan_settings',
    p_org_id,
    jsonb_build_object('actor_role', v_actor_role)
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_win_plan_settings(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, numeric, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_win_plan_settings(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, numeric, numeric, numeric, numeric
) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. RPC 3: public.create_field_log_entry(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_field_log_entry(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_activity_date date,
  p_activity_type text,
  p_volunteers_attended integer,
  p_attempts integer,
  p_contacts integer,
  p_support_ids integer,
  p_notes text,
  p_event_id uuid,
  p_shift_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_member_role text;
  v_org_status text;
  v_timezone text;
  v_today date;
  v_notes text := btrim(COALESCE(p_notes, ''));
  v_key text := btrim(COALESCE(p_idempotency_key, ''));
  v_existing public.field_log%ROWTYPE;
  v_inserted public.field_log%ROWTYPE;
  v_matches boolean;
BEGIN
  IF length(v_key) < 1 OR length(v_key) > 128 THEN
    RAISE EXCEPTION 'idempotency_key must be between 1 and 128 characters'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT m.role INTO v_member_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id
    AND m.role IN ('admin', 'organizer');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization membership required to create field log entries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT o.status, o.timezone INTO v_org_status, v_timezone
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- Step 1: Idempotency check FIRST (before suspended-org check so replays succeed).
  SELECT * INTO v_existing
  FROM public.field_log fl
  WHERE fl.org_id = p_org_id
    AND fl.idempotency_key = v_key;

  IF FOUND THEN
    v_matches :=
      v_existing.activity_date = p_activity_date
      AND v_existing.activity_type = p_activity_type
      AND v_existing.volunteers_attended = p_volunteers_attended
      AND v_existing.attempts = p_attempts
      AND v_existing.contacts = p_contacts
      AND v_existing.support_ids = p_support_ids
      AND v_existing.notes = v_notes
      AND v_existing.event_id IS NOT DISTINCT FROM p_event_id
      AND v_existing.shift_id IS NOT DISTINCT FROM p_shift_id;

    IF v_matches THEN
      RETURN jsonb_build_object('status', 'duplicate', 'entry', to_jsonb(v_existing));
    ELSE
      RETURN jsonb_build_object('status', 'conflict', 'entry', to_jsonb(v_existing));
    END IF;
  END IF;

  -- Step 2: Active-org and server-derived date checks (new inserts only).
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'org_suspended: Organization is suspended and read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_activity_date > v_today THEN
    RAISE EXCEPTION 'future_activity_date: Activity date cannot be in the future'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Step 3: Atomic insert with race-safe conflict re-check.
  INSERT INTO public.field_log (
    org_id,
    logged_by,
    event_id,
    shift_id,
    activity_date,
    activity_type,
    volunteers_attended,
    attempts,
    contacts,
    support_ids,
    notes,
    idempotency_key
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    p_event_id,
    p_shift_id,
    p_activity_date,
    p_activity_type,
    p_volunteers_attended,
    p_attempts,
    p_contacts,
    p_support_ids,
    v_notes,
    v_key
  )
  ON CONFLICT (org_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_inserted;

  IF NOT FOUND THEN
    SELECT * INTO v_existing
    FROM public.field_log fl
    WHERE fl.org_id = p_org_id
      AND fl.idempotency_key = v_key;

    v_matches :=
      v_existing.activity_date = p_activity_date
      AND v_existing.activity_type = p_activity_type
      AND v_existing.volunteers_attended = p_volunteers_attended
      AND v_existing.attempts = p_attempts
      AND v_existing.contacts = p_contacts
      AND v_existing.support_ids = p_support_ids
      AND v_existing.notes = v_notes
      AND v_existing.event_id IS NOT DISTINCT FROM p_event_id
      AND v_existing.shift_id IS NOT DISTINCT FROM p_shift_id;

    IF v_matches THEN
      RETURN jsonb_build_object('status', 'duplicate', 'entry', to_jsonb(v_existing));
    ELSE
      RETURN jsonb_build_object('status', 'conflict', 'entry', to_jsonb(v_existing));
    END IF;
  END IF;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'field_log.created',
    'field_log',
    v_inserted.id,
    jsonb_build_object(
      'activity_date', v_inserted.activity_date,
      'activity_type', v_inserted.activity_type,
      'attempts', v_inserted.attempts,
      'contacts', v_inserted.contacts,
      'support_ids', v_inserted.support_ids
    )
  );

  RETURN jsonb_build_object('status', 'created', 'entry', to_jsonb(v_inserted));
END;
$$;

REVOKE ALL ON FUNCTION public.create_field_log_entry(
  uuid, uuid, date, text, integer, integer, integer, integer, text, uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_field_log_entry(
  uuid, uuid, date, text, integer, integer, integer, integer, text, uuid, uuid, text
) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. RPC 4: public.update_field_log_entry(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_field_log_entry(
  p_org_id uuid,
  p_id uuid,
  p_actor_user_id uuid,
  p_activity_date date,
  p_activity_type text,
  p_volunteers_attended integer,
  p_attempts integer,
  p_contacts integer,
  p_support_ids integer,
  p_notes text,
  p_event_id uuid,
  p_shift_id uuid
)
RETURNS public.field_log
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_member_role text;
  v_org_status text;
  v_timezone text;
  v_today date;
  v_notes text := btrim(COALESCE(p_notes, ''));
  v_existing public.field_log%ROWTYPE;
  v_updated public.field_log%ROWTYPE;
BEGIN
  SELECT m.role INTO v_member_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id
    AND m.role IN ('admin', 'organizer');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization membership required to update field log entries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT o.status, o.timezone INTO v_org_status, v_timezone
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'org_suspended: Organization is suspended and read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_existing
  FROM public.field_log fl
  WHERE fl.id = p_id
    AND fl.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Field log entry not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_member_role <> 'admin' AND v_existing.logged_by IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Organizers may only edit their own field log entries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_today := (now() AT TIME ZONE v_timezone)::date;
  IF p_activity_date > v_today THEN
    RAISE EXCEPTION 'future_activity_date: Activity date cannot be in the future'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.field_log
  SET activity_date = p_activity_date,
      activity_type = p_activity_type,
      volunteers_attended = p_volunteers_attended,
      attempts = p_attempts,
      contacts = p_contacts,
      support_ids = p_support_ids,
      notes = v_notes,
      event_id = p_event_id,
      shift_id = p_shift_id
  WHERE id = p_id
    AND org_id = p_org_id
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'field_log.updated',
    'field_log',
    p_id,
    jsonb_build_object(
      'activity_date', v_updated.activity_date,
      'activity_type', v_updated.activity_type,
      'attempts', v_updated.attempts,
      'contacts', v_updated.contacts,
      'support_ids', v_updated.support_ids
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_field_log_entry(
  uuid, uuid, uuid, date, text, integer, integer, integer, integer, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_field_log_entry(
  uuid, uuid, uuid, date, text, integer, integer, integer, integer, text, uuid, uuid
) TO service_role;

-- ---------------------------------------------------------------------------
-- 9. RPC 5: public.delete_field_log_entry(...)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_field_log_entry(
  p_org_id uuid,
  p_id uuid,
  p_actor_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_deleted_date date;
  v_deleted_type text;
  v_deleted_attempts integer;
  v_deleted_contacts integer;
  v_deleted_support integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = p_actor_user_id
      AND m.role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Organization admin role required to delete field log entries'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'org_suspended: Organization is suspended and read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.field_log
  WHERE id = p_id
    AND org_id = p_org_id
  RETURNING activity_date, activity_type, attempts, contacts, support_ids
  INTO v_deleted_date, v_deleted_type, v_deleted_attempts, v_deleted_contacts, v_deleted_support;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Field log entry not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'field_log.deleted',
    'field_log',
    p_id,
    jsonb_build_object(
      'activity_date', v_deleted_date,
      'activity_type', v_deleted_type,
      'attempts', v_deleted_attempts,
      'contacts', v_deleted_contacts,
      'support_ids', v_deleted_support
    )
  );

  RETURN jsonb_build_object(
    'id', p_id,
    'deleted', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_field_log_entry(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_field_log_entry(uuid, uuid, uuid)
  TO service_role;
