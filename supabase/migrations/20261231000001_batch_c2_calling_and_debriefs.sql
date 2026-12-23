-- Batch C2 Stage C2-1: Relationship Calling Engine & Shift Debriefs
-- Governing spec: docs/batch-c2-relationship-calling-and-debrief-spec.md (v1.1)

-- ---------------------------------------------------------------------------
-- 1. Composite unique prerequisites on existing tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.supporter_activities
  ADD CONSTRAINT supporter_activities_id_org_key UNIQUE (id, org_id);

ALTER TABLE public.field_log
  ADD CONSTRAINT field_log_id_org_key UNIQUE (id, org_id);

-- ---------------------------------------------------------------------------
-- 2. Calling Engine Tables
-- ---------------------------------------------------------------------------
CREATE TABLE public.call_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  script_type text NOT NULL CHECK (script_type IN ('volunteer_recruitment', 'call_time')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  current_version_number integer NOT NULL DEFAULT 1 CHECK (current_version_number >= 1),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (id, org_id, script_type)
);

CREATE TABLE public.call_script_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  script_id uuid NOT NULL,
  script_type text NOT NULL CHECK (script_type IN ('volunteer_recruitment', 'call_time')),
  version_number integer NOT NULL CHECK (version_number >= 1),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 8000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id, script_type),
  UNIQUE (script_id, version_number),
  FOREIGN KEY (script_id, org_id, script_type)
    REFERENCES public.call_scripts(id, org_id, script_type) ON DELETE CASCADE
);

CREATE TABLE public.call_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 140),
  script_id uuid,
  source_segment_id uuid,
  target_event_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'paused', 'completed')),
  max_attempts smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (id, org_id),
  UNIQUE (id, org_id, session_type),
  CONSTRAINT call_sessions_target_event_type_check
    CHECK (target_event_id IS NULL OR session_type = 'volunteer_recruitment'),
  CONSTRAINT call_sessions_closed_at_check
    CHECK ((status = 'completed' AND closed_at IS NOT NULL) OR (status <> 'completed' AND closed_at IS NULL)),
  FOREIGN KEY (script_id, org_id, session_type)
    REFERENCES public.call_scripts(id, org_id, script_type) ON DELETE RESTRICT,
  FOREIGN KEY (source_segment_id, org_id)
    REFERENCES public.saved_segments(id, org_id) ON DELETE SET NULL (source_segment_id),
  FOREIGN KEY (target_event_id, org_id)
    REFERENCES public.events(id, org_id) ON DELETE SET NULL (target_event_id)
);

CREATE TABLE public.call_queue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  person_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'leased', 'completed', 'skipped', 'dnc_suppressed')
  ),
  leased_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lease_expires_at timestamptz,
  not_before timestamptz,
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_disposition text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (id, session_id, person_id, org_id, session_type),
  UNIQUE (session_id, person_id),
  CONSTRAINT call_queue_lease_consistency_check CHECK (
    (status = 'leased' AND leased_by IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'leased' AND leased_by IS NULL AND lease_expires_at IS NULL)
  ),
  FOREIGN KEY (session_id, org_id, session_type)
    REFERENCES public.call_sessions(id, org_id, session_type) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id)
    REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX call_queue_claim_idx
  ON public.call_queue_items (session_id, status, attempt_count ASC, created_at ASC, id ASC)
  WHERE status IN ('pending', 'leased');

CREATE INDEX call_queue_org_person_active_idx
  ON public.call_queue_items (org_id, person_id, lease_expires_at)
  WHERE status IN ('pending', 'leased');

CREATE TABLE public.call_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  queue_item_id uuid NOT NULL,
  person_id uuid NOT NULL,
  caller_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  caller_person_id uuid,
  script_version_id uuid,
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  disposition text NOT NULL CHECK (
    disposition IN (
      'answered_positive',
      'answered_neutral',
      'answered_declined',
      'left_voicemail',
      'no_answer',
      'callback',
      'wrong_number',
      'do_not_call'
    )
  ),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  callback_at timestamptz,
  pledge_amount_cents integer CHECK (
    pledge_amount_cents IS NULL OR (pledge_amount_cents > 0 AND pledge_amount_cents <= 100000000)
  ),
  rsvp_shift_id uuid,
  supporter_activity_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key),
  CONSTRAINT call_results_callback_check CHECK (
    (disposition = 'callback' AND callback_at IS NOT NULL)
    OR (disposition <> 'callback' AND callback_at IS NULL)
  ),
  CONSTRAINT call_results_pledge_type_check CHECK (
    pledge_amount_cents IS NULL OR session_type = 'call_time'
  ),
  CONSTRAINT call_results_rsvp_type_check CHECK (
    rsvp_shift_id IS NULL OR session_type = 'volunteer_recruitment'
  ),
  FOREIGN KEY (queue_item_id, session_id, person_id, org_id, session_type)
    REFERENCES public.call_queue_items(id, session_id, person_id, org_id, session_type) ON DELETE CASCADE,
  FOREIGN KEY (caller_person_id, org_id)
    REFERENCES public.people(id, org_id) ON DELETE SET NULL (caller_person_id),
  FOREIGN KEY (script_version_id, org_id, session_type)
    REFERENCES public.call_script_versions(id, org_id, script_type) ON DELETE RESTRICT,
  FOREIGN KEY (rsvp_shift_id, org_id)
    REFERENCES public.shifts(id, org_id) ON DELETE SET NULL (rsvp_shift_id),
  FOREIGN KEY (supporter_activity_id, org_id)
    REFERENCES public.supporter_activities(id, org_id) ON DELETE SET NULL (supporter_activity_id)
);

CREATE INDEX call_results_org_session_idx
  ON public.call_results (org_id, session_id, created_at DESC);

CREATE INDEX call_results_org_person_idx
  ON public.call_results (org_id, person_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 3. Structured Organizer Shift Debriefs Table
-- ---------------------------------------------------------------------------
CREATE TABLE public.shift_debriefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  field_log_id uuid,
  event_id uuid,
  shift_id uuid,
  debrief_date date NOT NULL,
  ward_precinct text CHECK (ward_precinct IS NULL OR char_length(ward_precinct) <= 64),
  turnout_vibe text NOT NULL CHECK (turnout_vibe IN ('strong', 'steady', 'tough')),
  -- Controlled issue taxonomy ONLY (provably zero-PII for Weekly Coordinator Digest)
  issue_tags text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(issue_tags) <= 6
    AND issue_tags <@ ARRAY[
      'economy_cost_of_living',
      'housing',
      'education_schools',
      'healthcare',
      'taxes',
      'public_safety',
      'transit_infrastructure',
      'environment_climate',
      'voting_rights',
      'local_services',
      'other'
    ]::text[]
  ),
  issue_notes text NOT NULL DEFAULT '' CHECK (char_length(issue_notes) <= 1000),
  turf_blockers text NOT NULL DEFAULT '' CHECK (char_length(turf_blockers) <= 1000),
  standout_volunteers text NOT NULL DEFAULT '' CHECK (char_length(standout_volunteers) <= 1000),
  general_notes text NOT NULL DEFAULT '' CHECK (char_length(general_notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_debriefs_shift_requires_event CHECK (shift_id IS NULL OR event_id IS NOT NULL),
  FOREIGN KEY (field_log_id, org_id) REFERENCES public.field_log(id, org_id) ON DELETE SET NULL (field_log_id),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE SET NULL (event_id),
  FOREIGN KEY (shift_id, event_id, org_id) REFERENCES public.shifts(id, event_id, org_id) ON DELETE SET NULL (shift_id)
);

CREATE INDEX shift_debriefs_org_date_idx
  ON public.shift_debriefs (org_id, debrief_date DESC, created_at DESC);

-- ---------------------------------------------------------------------------
-- 4. Triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_call_scripts_touch_updated_at
  BEFORE UPDATE ON public.call_scripts
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_call_sessions_touch_updated_at
  BEFORE UPDATE ON public.call_sessions
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_call_queue_items_touch_updated_at
  BEFORE UPDATE ON public.call_queue_items
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_shift_debriefs_touch_updated_at
  BEFORE UPDATE ON public.shift_debriefs
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

-- Safely release active leases if a caller auth.users row is deleted (prevents CHECK violation)
CREATE OR REPLACE FUNCTION private.release_lease_on_caller_null()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.leased_by IS NULL AND NEW.status = 'leased' THEN
    NEW.status := 'pending';
    NEW.lease_expires_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.release_lease_on_caller_null()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_call_queue_release_on_caller_null
  BEFORE UPDATE OF leased_by ON public.call_queue_items
  FOR EACH ROW EXECUTE FUNCTION private.release_lease_on_caller_null();

-- Clear both event_id and shift_id on event deletion to preserve shift_debriefs_shift_requires_event
CREATE OR REPLACE FUNCTION private.clear_shift_debrief_event_refs()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.shift_debriefs
  SET event_id = NULL,
      shift_id = NULL
  WHERE org_id = OLD.org_id
    AND event_id = OLD.id;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.clear_shift_debrief_event_refs()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_events_clear_shift_debrief_refs
  BEFORE DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION private.clear_shift_debrief_event_refs();

-- ---------------------------------------------------------------------------
-- 5. Direct, Auditable RLS Policies & Explicit Grants (All 6 Tables)
-- ---------------------------------------------------------------------------
ALTER TABLE public.call_scripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_script_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_queue_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_debriefs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.call_scripts,
  public.call_script_versions,
  public.call_sessions,
  public.call_queue_items,
  public.call_results,
  public.shift_debriefs
FROM PUBLIC, anon, authenticated;

GRANT ALL ON
  public.call_scripts,
  public.call_script_versions,
  public.call_sessions,
  public.call_queue_items,
  public.call_results,
  public.shift_debriefs
TO service_role;

GRANT SELECT ON
  public.call_scripts,
  public.call_script_versions,
  public.call_sessions,
  public.call_queue_items,
  public.call_results,
  public.shift_debriefs
TO authenticated;

CREATE POLICY call_scripts_select_authenticated
  ON public.call_scripts
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (private.user_org_role(org_id) = 'organizer' AND script_type <> 'call_time')
  );

CREATE POLICY call_script_versions_select_authenticated
  ON public.call_script_versions
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (private.user_org_role(org_id) = 'organizer' AND script_type <> 'call_time')
  );

CREATE POLICY call_sessions_select_authenticated
  ON public.call_sessions
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (private.user_org_role(org_id) = 'organizer' AND session_type <> 'call_time')
  );

CREATE POLICY call_queue_items_select_authenticated
  ON public.call_queue_items
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (private.user_org_role(org_id) = 'organizer' AND session_type <> 'call_time')
  );

CREATE POLICY call_results_select_authenticated
  ON public.call_results
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (private.user_org_role(org_id) = 'organizer' AND session_type <> 'call_time')
  );

CREATE POLICY shift_debriefs_select_authenticated
  ON public.shift_debriefs
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- ---------------------------------------------------------------------------
-- 6. Private helper for calling auth validation (service_role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.require_calling_staff_actor(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_mode text,
  p_require_active_org boolean DEFAULT true,
  p_require_admin boolean DEFAULT false
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_require_active_org AND v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id
    AND m.role IN ('admin', 'organizer');

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_role = 'admin' AND coalesce(p_actor_aal, '') <> 'aal2' THEN
    RAISE EXCEPTION 'MFA required' USING ERRCODE = '42501';
  END IF;

  IF p_require_admin AND v_role <> 'admin' THEN
    RAISE EXCEPTION 'Admin role with MFA (aal2) required' USING ERRCODE = '42501';
  END IF;

  IF p_mode = 'call_time' AND NOT coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  ) THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for call time'
      USING ERRCODE = '42501';
  END IF;

  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION private.require_calling_staff_actor(uuid, uuid, text, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.require_calling_staff_actor(uuid, uuid, text, text, boolean, boolean)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Server-only SECURITY DEFINER RPCs (13 new + 1 upgraded; service_role only)
-- ---------------------------------------------------------------------------

-- RPC 1: create_call_script
CREATE OR REPLACE FUNCTION public.create_call_script(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_script_type text,
  p_title text,
  p_body text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_script public.call_scripts;
  v_version public.call_script_versions;
BEGIN
  IF p_script_type IS NULL OR p_script_type NOT IN ('volunteer_recruitment', 'call_time') THEN
    RAISE EXCEPTION 'Invalid script_type' USING ERRCODE = '22023';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, p_script_type, true, false
  );

  IF p_title IS NULL OR length(trim(p_title)) < 1 OR length(trim(p_title)) > 120 THEN
    RAISE EXCEPTION 'Invalid script title' USING ERRCODE = '22023';
  END IF;

  IF p_body IS NULL OR length(trim(p_body)) < 1 OR char_length(p_body) > 8000 THEN
    RAISE EXCEPTION 'Invalid script body' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.call_scripts (
    org_id, script_type, title, status, current_version_number, created_by
  ) VALUES (
    p_org_id, p_script_type, trim(p_title), 'active', 1, p_actor_user_id
  )
  RETURNING * INTO v_script;

  INSERT INTO public.call_script_versions (
    org_id, script_id, script_type, version_number, body, created_by
  ) VALUES (
    p_org_id, v_script.id, p_script_type, 1, p_body, p_actor_user_id
  )
  RETURNING * INTO v_version;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'call_script.created',
    'call_script',
    v_script.id,
    jsonb_build_object('script_type', v_script.script_type, 'version_number', 1)
  );

  RETURN jsonb_build_object('script', to_jsonb(v_script), 'current_version', to_jsonb(v_version));
END;
$$;

REVOKE ALL ON FUNCTION public.create_call_script(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_call_script(uuid, uuid, text, text, text, text)
  TO service_role;

-- RPC 2: update_call_script (archive-only; FOR UPDATE locks script row before version bump)
CREATE OR REPLACE FUNCTION public.update_call_script(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_script_id uuid,
  p_title text DEFAULT NULL,
  p_body text DEFAULT NULL,
  p_status text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_script public.call_scripts;
  v_current_ver public.call_script_versions;
  v_new_ver integer;
  v_role text;
  v_next_title text;
  v_next_status text;
  v_action text := 'call_script.updated';
BEGIN
  SELECT * INTO v_script
  FROM public.call_scripts cs
  WHERE cs.id = p_script_id
    AND cs.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call script not found' USING ERRCODE = 'P0002';
  END IF;

  v_role := private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_script.script_type, true, false
  );

  IF p_status IS NOT NULL THEN
    IF p_status NOT IN ('active', 'archived') THEN
      RAISE EXCEPTION 'Invalid script status' USING ERRCODE = '22023';
    END IF;
    IF p_status <> v_script.status THEN
      IF v_role <> 'admin' OR coalesce(p_actor_aal, '') <> 'aal2' THEN
        RAISE EXCEPTION 'Admin role with MFA (aal2) required to archive or restore scripts'
          USING ERRCODE = '42501';
      END IF;
      IF p_status = 'archived' THEN
        v_action := 'call_script.archived';
      END IF;
    END IF;
    v_next_status := p_status;
  ELSE
    v_next_status := v_script.status;
  END IF;

  IF p_title IS NOT NULL THEN
    IF length(trim(p_title)) < 1 OR length(trim(p_title)) > 120 THEN
      RAISE EXCEPTION 'Invalid script title' USING ERRCODE = '22023';
    END IF;
    v_next_title := trim(p_title);
  ELSE
    v_next_title := v_script.title;
  END IF;

  SELECT * INTO v_current_ver
  FROM public.call_script_versions v
  WHERE v.script_id = v_script.id
    AND v.org_id = p_org_id
    AND v.version_number = v_script.current_version_number;

  v_new_ver := v_script.current_version_number;
  IF p_body IS NOT NULL THEN
    IF length(trim(p_body)) < 1 OR char_length(p_body) > 8000 THEN
      RAISE EXCEPTION 'Invalid script body' USING ERRCODE = '22023';
    END IF;
    IF v_current_ver.id IS NULL OR p_body <> v_current_ver.body THEN
      v_new_ver := v_script.current_version_number + 1;
      INSERT INTO public.call_script_versions (
        org_id, script_id, script_type, version_number, body, created_by
      ) VALUES (
        p_org_id, v_script.id, v_script.script_type, v_new_ver, p_body, p_actor_user_id
      )
      RETURNING * INTO v_current_ver;
    END IF;
  END IF;

  UPDATE public.call_scripts
  SET title = v_next_title,
      status = v_next_status,
      current_version_number = v_new_ver
  WHERE id = v_script.id
    AND org_id = p_org_id
  RETURNING * INTO v_script;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    v_action,
    'call_script',
    v_script.id,
    jsonb_build_object(
      'script_type', v_script.script_type,
      'status', v_script.status,
      'version_number', v_script.current_version_number
    )
  );

  RETURN jsonb_build_object('script', to_jsonb(v_script), 'current_version', to_jsonb(v_current_ver));
END;
$$;

REVOKE ALL ON FUNCTION public.update_call_script(uuid, uuid, text, uuid, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_call_script(uuid, uuid, text, uuid, text, text, text)
  TO service_role;

-- RPC 3: create_call_session
CREATE OR REPLACE FUNCTION public.create_call_session(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_type text,
  p_title text,
  p_script_id uuid DEFAULT NULL,
  p_source_segment_id uuid DEFAULT NULL,
  p_target_event_id uuid DEFAULT NULL,
  p_max_attempts smallint DEFAULT 3
)
RETURNS public.call_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.call_sessions;
  v_script public.call_scripts;
  v_seg public.saved_segments;
BEGIN
  IF p_session_type IS NULL OR p_session_type NOT IN ('volunteer_recruitment', 'call_time') THEN
    RAISE EXCEPTION 'Invalid session_type' USING ERRCODE = '22023';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, p_session_type, true, false
  );

  IF p_title IS NULL OR length(trim(p_title)) < 1 OR length(trim(p_title)) > 140 THEN
    RAISE EXCEPTION 'Invalid session title' USING ERRCODE = '22023';
  END IF;

  IF p_max_attempts IS NULL OR p_max_attempts < 1 OR p_max_attempts > 10 THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 10' USING ERRCODE = '22023';
  END IF;

  IF p_script_id IS NOT NULL THEN
    SELECT * INTO v_script
    FROM public.call_scripts cs
    WHERE cs.id = p_script_id
      AND cs.org_id = p_org_id;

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
    WHERE ss.id = p_source_segment_id
      AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    -- Spec v1.1 §4: NEVER allow financial segments in volunteer_recruitment sessions (even for admin)
    IF p_session_type = 'volunteer_recruitment' AND v_seg.requires_financial_access THEN
      RAISE EXCEPTION 'Financial segments cannot be used for volunteer recruitment sessions'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.call_sessions (
    org_id, session_type, title, script_id, source_segment_id, target_event_id,
    status, max_attempts, created_by, closed_at
  ) VALUES (
    p_org_id, p_session_type, trim(p_title), p_script_id, p_source_segment_id, p_target_event_id,
    'active', p_max_attempts, p_actor_user_id, NULL
  )
  RETURNING * INTO v_session;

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
      'has_target_event', v_session.target_event_id IS NOT NULL
    )
  );

  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.create_call_session(uuid, uuid, text, text, text, uuid, uuid, uuid, smallint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_call_session(uuid, uuid, text, text, text, uuid, uuid, uuid, smallint)
  TO service_role;

-- RPC 4: update_call_session
CREATE OR REPLACE FUNCTION public.update_call_session(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_id uuid,
  p_title text DEFAULT NULL,
  p_script_id uuid DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_max_attempts smallint DEFAULT NULL
)
RETURNS public.call_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.call_sessions;
  v_script public.call_scripts;
  v_role text;
  v_next_title text;
  v_next_script_id uuid;
  v_next_status text;
  v_next_max smallint;
  v_next_closed_at timestamptz;
BEGIN
  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = p_session_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call session not found' USING ERRCODE = 'P0002';
  END IF;

  v_role := private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, true, false
  );

  v_next_title := CASE
    WHEN p_title IS NULL THEN v_session.title
    WHEN length(trim(p_title)) BETWEEN 1 AND 140 THEN trim(p_title)
    ELSE NULL
  END;
  IF v_next_title IS NULL THEN
    RAISE EXCEPTION 'Invalid session title' USING ERRCODE = '22023';
  END IF;

  v_next_max := coalesce(p_max_attempts, v_session.max_attempts);
  IF v_next_max < 1 OR v_next_max > 10 THEN
    RAISE EXCEPTION 'max_attempts must be between 1 and 10' USING ERRCODE = '22023';
  END IF;

  IF p_script_id IS NOT NULL THEN
    SELECT * INTO v_script
    FROM public.call_scripts cs
    WHERE cs.id = p_script_id
      AND cs.org_id = p_org_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Call script not found' USING ERRCODE = 'P0002';
    END IF;
    IF v_script.script_type <> v_session.session_type THEN
      RAISE EXCEPTION 'Script type does not match session type' USING ERRCODE = '22023';
    END IF;
    v_next_script_id := p_script_id;
  ELSE
    v_next_script_id := v_session.script_id;
  END IF;

  v_next_status := coalesce(p_status, v_session.status);
  IF v_next_status NOT IN ('draft', 'active', 'paused', 'completed') THEN
    RAISE EXCEPTION 'Invalid session status' USING ERRCODE = '22023';
  END IF;

  v_next_closed_at := v_session.closed_at;
  IF v_next_status = 'completed' AND v_session.status <> 'completed' THEN
    IF v_role <> 'admin' AND v_session.created_by IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'Only an admin (aal2) or session creator may close this session'
        USING ERRCODE = '42501';
    END IF;
    v_next_closed_at := now();
  ELSIF v_next_status <> 'completed' AND v_session.status = 'completed' THEN
    IF v_role <> 'admin' AND v_session.created_by IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'Only an admin (aal2) or session creator may reopen this session'
        USING ERRCODE = '42501';
    END IF;
    v_next_closed_at := NULL;
  END IF;

  UPDATE public.call_sessions
  SET title = v_next_title,
      script_id = v_next_script_id,
      status = v_next_status,
      max_attempts = v_next_max,
      closed_at = v_next_closed_at
  WHERE id = v_session.id
    AND org_id = p_org_id
  RETURNING * INTO v_session;

  IF v_next_status = 'completed' THEN
    UPDATE public.call_queue_items
    SET status = 'pending',
        leased_by = NULL,
        lease_expires_at = NULL
    WHERE session_id = v_session.id
      AND org_id = p_org_id
      AND status = 'leased';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'call_session.updated',
    'call_session',
    v_session.id,
    jsonb_build_object('session_type', v_session.session_type, 'status', v_session.status)
  );

  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.update_call_session(uuid, uuid, text, uuid, text, uuid, text, smallint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_call_session(uuid, uuid, text, uuid, text, uuid, text, smallint)
  TO service_role;

-- RPC 5: populate_call_session_queue
CREATE OR REPLACE FUNCTION public.populate_call_session_queue(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_id uuid,
  p_segment_id uuid DEFAULT NULL,
  p_person_ids uuid[] DEFAULT NULL,
  p_limit integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.call_sessions;
  v_seg public.saved_segments;
  v_limit integer;
  v_skipped_already_queued integer := 0;
  v_skipped_dnc integer := 0;
  v_skipped_bad_phone integer := 0;
  v_skipped_no_phone integer := 0;
  v_total_eligible integer := 0;
  v_added integer := 0;
BEGIN
  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = p_session_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call session not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, true, false
  );

  IF v_session.status = 'completed' THEN
    RAISE EXCEPTION 'Cannot populate queue of a completed call session' USING ERRCODE = '22023';
  END IF;

  v_limit := LEAST(GREATEST(coalesce(p_limit, 500), 1), 500);

  IF p_segment_id IS NOT NULL THEN
    SELECT * INTO v_seg
    FROM public.saved_segments ss
    WHERE ss.id = p_segment_id
      AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    -- Spec v1.1 §4: NEVER allow financial segments into volunteer_recruitment queues (even for admin)
    IF v_session.session_type = 'volunteer_recruitment' AND v_seg.requires_financial_access THEN
      RAISE EXCEPTION 'Financial segments cannot populate volunteer recruitment queues'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_segment_id IS NULL AND (p_person_ids IS NULL OR cardinality(p_person_ids) = 0) THEN
    RETURN jsonb_build_object(
      'added', 0,
      'skipped_already_queued', 0,
      'skipped_dnc', 0,
      'skipped_bad_phone', 0,
      'skipped_no_phone', 0,
      'remaining_eligible', 0
    );
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _c2_candidates (
    person_id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL,
    bucket text NOT NULL
  ) ON COMMIT DROP;
  TRUNCATE _c2_candidates;

  CREATE TEMP TABLE IF NOT EXISTS _c2_candidate_ids (
    person_id uuid PRIMARY KEY
  ) ON COMMIT DROP;
  TRUNCATE _c2_candidate_ids;

  IF p_segment_id IS NOT NULL THEN
    INSERT INTO _c2_candidate_ids (person_id)
    SELECT seg.person_id
    FROM private.segment_matching_people(
      p_org_id,
      v_seg.filter_spec,
      (v_session.session_type = 'call_time'),
      false
    ) seg
    ON CONFLICT (person_id) DO NOTHING;
  END IF;

  IF p_person_ids IS NOT NULL AND cardinality(p_person_ids) > 0 THEN
    INSERT INTO _c2_candidate_ids (person_id)
    SELECT DISTINCT u.pid
    FROM unnest(p_person_ids) AS u(pid)
    WHERE u.pid IS NOT NULL
    ON CONFLICT (person_id) DO NOTHING;
  END IF;

  INSERT INTO _c2_candidates (person_id, created_at, bucket)
  SELECT
    p.id,
    p.created_at,
    CASE
      WHEN EXISTS (
        SELECT 1
        FROM public.call_queue_items q
        WHERE q.session_id = p_session_id
          AND q.org_id = p_org_id
          AND q.person_id = p.id
      ) THEN 'already_queued'
      WHEN p.do_not_call OR p.do_not_contact THEN 'dnc'
      WHEN p.bad_phone THEN 'bad_phone'
      WHEN p.phone IS NULL OR trim(p.phone) = '' THEN 'no_phone'
      ELSE 'eligible'
    END
  FROM public.people p
  INNER JOIN _c2_candidate_ids ci
    ON ci.person_id = p.id
  WHERE p.org_id = p_org_id;

  SELECT
    COUNT(*) FILTER (WHERE bucket = 'already_queued')::integer,
    COUNT(*) FILTER (WHERE bucket = 'dnc')::integer,
    COUNT(*) FILTER (WHERE bucket = 'bad_phone')::integer,
    COUNT(*) FILTER (WHERE bucket = 'no_phone')::integer,
    COUNT(*) FILTER (WHERE bucket = 'eligible')::integer
  INTO
    v_skipped_already_queued,
    v_skipped_dnc,
    v_skipped_bad_phone,
    v_skipped_no_phone,
    v_total_eligible
  FROM _c2_candidates;

  WITH to_insert AS (
    SELECT c.person_id
    FROM _c2_candidates c
    WHERE c.bucket = 'eligible'
    ORDER BY c.created_at ASC, c.person_id ASC
    LIMIT v_limit
  ),
  inserted AS (
    INSERT INTO public.call_queue_items (
      org_id, session_id, session_type, person_id, status
    )
    SELECT p_org_id, p_session_id, v_session.session_type, ti.person_id, 'pending'
    FROM to_insert ti
    ON CONFLICT (session_id, person_id) DO NOTHING
    RETURNING id
  )
  SELECT COUNT(*)::integer INTO v_added FROM inserted;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'call_session.queue_populated',
    'call_session',
    p_session_id,
    jsonb_build_object(
      'added', v_added,
      'skipped_already_queued', v_skipped_already_queued,
      'skipped_dnc', v_skipped_dnc,
      'skipped_bad_phone', v_skipped_bad_phone,
      'skipped_no_phone', v_skipped_no_phone,
      'remaining_eligible', GREATEST(v_total_eligible - v_added, 0)
    )
  );

  RETURN jsonb_build_object(
    'added', v_added,
    'skipped_already_queued', v_skipped_already_queued,
    'skipped_dnc', v_skipped_dnc,
    'skipped_bad_phone', v_skipped_bad_phone,
    'skipped_no_phone', v_skipped_no_phone,
    'remaining_eligible', GREATEST(v_total_eligible - v_added, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.populate_call_session_queue(uuid, uuid, text, uuid, uuid, uuid[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.populate_call_session_queue(uuid, uuid, text, uuid, uuid, uuid[], integer)
  TO service_role;

-- RPC 6: claim_next_call_queue_item (sticky reload + org-wide single-lease guard + live DNC check)
CREATE OR REPLACE FUNCTION public.claim_next_call_queue_item(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.call_sessions;
  v_item public.call_queue_items;
  v_person record;
BEGIN
  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = p_session_id
    AND s.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call session not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, true, false
  );

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Call session is not active' USING ERRCODE = '22023';
  END IF;

  -- Sticky reload: if caller already holds an active unexpired lease in this session, extend and return it
  SELECT * INTO v_item
  FROM public.call_queue_items q
  WHERE q.session_id = p_session_id
    AND q.org_id = p_org_id
    AND q.status = 'leased'
    AND q.leased_by = p_actor_user_id
    AND q.lease_expires_at > now()
  ORDER BY q.lease_expires_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    SELECT
      p.id, p.first_name, p.last_name, p.email, p.phone, p.notes,
      p.ward_precinct, p.preferred_language, p.pipeline_stage,
      p.preferred_contact_method, p.do_not_call, p.do_not_contact, p.bad_phone
    INTO v_person
    FROM public.people p
    WHERE p.id = v_item.person_id
      AND p.org_id = p_org_id;

    IF v_person.do_not_call OR v_person.do_not_contact THEN
      UPDATE public.call_queue_items
      SET status = 'dnc_suppressed',
          leased_by = NULL,
          lease_expires_at = NULL
      WHERE id = v_item.id AND org_id = p_org_id;
    ELSIF v_person.bad_phone OR v_person.phone IS NULL OR trim(v_person.phone) = '' THEN
      UPDATE public.call_queue_items
      SET status = 'skipped',
          leased_by = NULL,
          lease_expires_at = NULL
      WHERE id = v_item.id AND org_id = p_org_id;
    ELSE
      UPDATE public.call_queue_items
      SET lease_expires_at = now() + interval '10 minutes'
      WHERE id = v_item.id AND org_id = p_org_id
      RETURNING * INTO v_item;

      RETURN jsonb_build_object(
        'item', to_jsonb(v_item),
        'person', to_jsonb(v_person)
      );
    END IF;
  END IF;

  -- Claim loop with FOR UPDATE SKIP LOCKED and org-wide single-lease guard
  LOOP
    SELECT q.* INTO v_item
    FROM public.call_queue_items q
    WHERE q.session_id = p_session_id
      AND q.org_id = p_org_id
      AND (
        (q.status = 'pending' AND (q.not_before IS NULL OR q.not_before <= now()))
        OR (q.status = 'leased' AND q.lease_expires_at <= now())
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.call_queue_items q2
        WHERE q2.org_id = p_org_id
          AND q2.person_id = q.person_id
          AND q2.status = 'leased'
          AND q2.lease_expires_at > now()
          AND q2.id <> q.id
      )
    ORDER BY q.attempt_count ASC, q.created_at ASC, q.id ASC
    LIMIT 1
    FOR UPDATE OF q SKIP LOCKED;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('item', NULL, 'person', NULL);
    END IF;

    SELECT
      p.id, p.first_name, p.last_name, p.email, p.phone, p.notes,
      p.ward_precinct, p.preferred_language, p.pipeline_stage,
      p.preferred_contact_method, p.do_not_call, p.do_not_contact, p.bad_phone
    INTO v_person
    FROM public.people p
    WHERE p.id = v_item.person_id
      AND p.org_id = p_org_id;

    IF v_person.do_not_call OR v_person.do_not_contact THEN
      UPDATE public.call_queue_items
      SET status = 'dnc_suppressed',
          leased_by = NULL,
          lease_expires_at = NULL
      WHERE id = v_item.id AND org_id = p_org_id;
      CONTINUE;
    END IF;

    IF v_person.bad_phone OR v_person.phone IS NULL OR trim(v_person.phone) = '' THEN
      UPDATE public.call_queue_items
      SET status = 'skipped',
          leased_by = NULL,
          lease_expires_at = NULL
      WHERE id = v_item.id AND org_id = p_org_id;
      CONTINUE;
    END IF;

    UPDATE public.call_queue_items
    SET status = 'leased',
        leased_by = p_actor_user_id,
        lease_expires_at = now() + interval '10 minutes'
    WHERE id = v_item.id AND org_id = p_org_id
    RETURNING * INTO v_item;

    RETURN jsonb_build_object(
      'item', to_jsonb(v_item),
      'person', to_jsonb(v_person)
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_next_call_queue_item(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_next_call_queue_item(uuid, uuid, text, uuid)
  TO service_role;

-- RPC 7: heartbeat_call_queue_lease
CREATE OR REPLACE FUNCTION public.heartbeat_call_queue_lease(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_queue_item_id uuid
)
RETURNS public.call_queue_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_item public.call_queue_items;
  v_session public.call_sessions;
BEGIN
  SELECT * INTO v_item
  FROM public.call_queue_items q
  WHERE q.id = p_queue_item_id
    AND q.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call queue item not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = v_item.session_id
    AND s.org_id = p_org_id;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, true, false
  );

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'lease_lost' USING ERRCODE = 'P0001';
  END IF;

  IF v_item.status = 'dnc_suppressed' THEN
    RAISE EXCEPTION 'dnc_suppressed' USING ERRCODE = 'P0001';
  END IF;

  IF v_item.status <> 'leased'
     OR v_item.leased_by IS DISTINCT FROM p_actor_user_id
     OR v_item.lease_expires_at <= now() THEN
    RAISE EXCEPTION 'lease_lost' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.call_queue_items
  SET lease_expires_at = now() + interval '10 minutes'
  WHERE id = v_item.id AND org_id = p_org_id
  RETURNING * INTO v_item;

  RETURN v_item;
END;
$$;

REVOKE ALL ON FUNCTION public.heartbeat_call_queue_lease(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.heartbeat_call_queue_lease(uuid, uuid, text, uuid)
  TO service_role;

-- RPC 8: release_call_queue_lease
CREATE OR REPLACE FUNCTION public.release_call_queue_lease(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_queue_item_id uuid
)
RETURNS public.call_queue_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_item public.call_queue_items;
  v_role text;
BEGIN
  SELECT * INTO v_item
  FROM public.call_queue_items q
  WHERE q.id = p_queue_item_id
    AND q.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call queue item not found' USING ERRCODE = 'P0002';
  END IF;

  v_role := private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_item.session_type, true, false
  );

  IF v_item.status = 'leased' THEN
    IF v_item.leased_by IS DISTINCT FROM p_actor_user_id AND v_role <> 'admin' THEN
      RAISE EXCEPTION 'Only the caller holding this lease or an admin (aal2) may release it'
        USING ERRCODE = '42501';
    END IF;

    UPDATE public.call_queue_items
    SET status = 'pending',
        leased_by = NULL,
        lease_expires_at = NULL
    WHERE id = v_item.id AND org_id = p_org_id
    RETURNING * INTO v_item;
  END IF;

  RETURN v_item;
END;
$$;

REVOKE ALL ON FUNCTION public.release_call_queue_lease(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_call_queue_lease(uuid, uuid, text, uuid)
  TO service_role;

-- RPC 9: record_call_result (idempotency + live auth + atomic inline RSVP + CRM/queue transitions)
CREATE OR REPLACE FUNCTION public.record_call_result(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_queue_item_id uuid,
  p_idempotency_key text,
  p_disposition text,
  p_notes text DEFAULT '',
  p_callback_at timestamptz DEFAULT NULL,
  p_pledge_amount_cents integer DEFAULT NULL,
  p_rsvp_shift_id uuid DEFAULT NULL,
  p_manage_token_id uuid DEFAULT NULL,
  p_manage_hash text DEFAULT NULL,
  p_manage_key_ver smallint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_notes text := coalesce(p_notes, '');
  v_existing public.call_results;
  v_item public.call_queue_items;
  v_session public.call_sessions;
  v_org_tz text;
  v_org_today date;
  v_caller_person_id uuid;
  v_script_version_id uuid;
  v_shift record;
  v_taken integer;
  v_newly_inserted integer := 0;
  v_shift_ids_json jsonb;
  v_rsvp_ids_json jsonb;
  v_shifts_json jsonb;
  v_outbox_id uuid := NULL;
  v_activity_id uuid := NULL;
  v_result public.call_results;
  v_new_attempts smallint;
  v_next_status text;
  v_next_not_before timestamptz := NULL;
  v_touch_title text;
BEGIN
  IF p_idempotency_key IS NULL
     OR length(trim(p_idempotency_key)) < 1
     OR length(trim(p_idempotency_key)) > 128 THEN
    RAISE EXCEPTION 'Invalid idempotency_key' USING ERRCODE = '22023';
  END IF;

  IF p_disposition IS NULL OR p_disposition NOT IN (
    'answered_positive',
    'answered_neutral',
    'answered_declined',
    'left_voicemail',
    'no_answer',
    'callback',
    'wrong_number',
    'do_not_call'
  ) THEN
    RAISE EXCEPTION 'Invalid disposition' USING ERRCODE = '22023';
  END IF;

  IF char_length(v_notes) > 2000 THEN
    RAISE EXCEPTION 'Notes must be at most 2000 characters' USING ERRCODE = '22023';
  END IF;

  -- Step 1: Idempotency check BEFORE mutating anything
  SELECT * INTO v_existing
  FROM public.call_results cr
  WHERE cr.org_id = p_org_id
    AND cr.idempotency_key = p_idempotency_key;

  IF FOUND THEN
    PERFORM private.require_calling_staff_actor(
      p_org_id, p_actor_user_id, p_actor_aal, v_existing.session_type, true, false
    );

    IF v_existing.queue_item_id = p_queue_item_id
       AND v_existing.disposition = p_disposition
       AND v_existing.notes = v_notes
       AND v_existing.callback_at IS NOT DISTINCT FROM p_callback_at
       AND v_existing.pledge_amount_cents IS NOT DISTINCT FROM p_pledge_amount_cents
       AND v_existing.rsvp_shift_id IS NOT DISTINCT FROM p_rsvp_shift_id THEN
      RETURN jsonb_build_object(
        'status', 'duplicate',
        'result', to_jsonb(v_existing),
        'outbox_id', NULL
      );
    END IF;

    RAISE EXCEPTION 'idempotency_conflict' USING ERRCODE = '23505';
  END IF;

  -- Step 2: Lock queue item, verify active org, active session, live auth (catches revoked can_call_time!), and lease
  SELECT * INTO v_item
  FROM public.call_queue_items q
  WHERE q.id = p_queue_item_id
    AND q.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call queue item not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = v_item.session_id
    AND s.org_id = p_org_id;

  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, v_session.session_type, true, false
  );

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Call session is not active' USING ERRCODE = '22023';
  END IF;

  IF v_item.status = 'dnc_suppressed' THEN
    RAISE EXCEPTION 'dnc_suppressed' USING ERRCODE = 'P0001';
  END IF;

  IF v_item.status <> 'leased'
     OR v_item.leased_by IS DISTINCT FROM p_actor_user_id
     OR v_item.lease_expires_at <= now() THEN
    RAISE EXCEPTION 'lease_lost' USING ERRCODE = 'P0001';
  END IF;

  IF p_disposition = 'callback' THEN
    IF p_callback_at IS NULL
       OR p_callback_at <= now()
       OR p_callback_at > now() + interval '30 days' THEN
      RAISE EXCEPTION 'callback_at must be in the future and within 30 days'
        USING ERRCODE = '22023';
    END IF;
  ELSIF p_callback_at IS NOT NULL THEN
    RAISE EXCEPTION 'callback_at is only allowed for callback disposition'
      USING ERRCODE = '22023';
  END IF;

  IF p_pledge_amount_cents IS NOT NULL THEN
    IF v_session.session_type <> 'call_time' THEN
      RAISE EXCEPTION 'pledge_amount_cents is only allowed for call_time sessions'
        USING ERRCODE = '22023';
    END IF;
    IF p_pledge_amount_cents <= 0 OR p_pledge_amount_cents > 100000000 THEN
      RAISE EXCEPTION 'Invalid pledge_amount_cents' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_rsvp_shift_id IS NOT NULL AND v_session.session_type <> 'volunteer_recruitment' THEN
    RAISE EXCEPTION 'rsvp_shift_id is only allowed for volunteer_recruitment sessions'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.timezone INTO v_org_tz FROM public.orgs o WHERE o.id = p_org_id;
  v_org_today := (now() AT TIME ZONE v_org_tz)::date;

  SELECT pa.person_id INTO v_caller_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id
  LIMIT 1;

  IF v_session.script_id IS NOT NULL THEN
    SELECT v.id INTO v_script_version_id
    FROM public.call_scripts cs
    INNER JOIN public.call_script_versions v
      ON v.script_id = cs.id
     AND v.org_id = cs.org_id
     AND v.script_type = cs.script_type
     AND v.version_number = cs.current_version_number
    WHERE cs.id = v_session.script_id
      AND cs.org_id = p_org_id;
  END IF;

  -- Step 3: Atomic inline shift RSVP (rolling back on shift_full preserves caller lease!)
  IF p_rsvp_shift_id IS NOT NULL THEN
    IF v_session.target_event_id IS NULL THEN
      RAISE EXCEPTION 'Session has no target_event_id for inline RSVP' USING ERRCODE = '22023';
    END IF;
    IF p_manage_token_id IS NULL OR p_manage_hash IS NULL OR p_manage_key_ver IS NULL THEN
      RAISE EXCEPTION 'Manage token metadata is required for inline RSVP' USING ERRCODE = '22023';
    END IF;

    SELECT s.id, s.capacity, s.status, s.ends_at, e.status AS event_status
    INTO v_shift
    FROM public.shifts s
    INNER JOIN public.events e
      ON e.id = s.event_id
     AND e.org_id = s.org_id
    WHERE s.id = p_rsvp_shift_id
      AND s.org_id = p_org_id
      AND s.event_id = v_session.target_event_id
    FOR UPDATE OF s;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Shift not found for session target event' USING ERRCODE = 'P0002';
    END IF;

    IF v_shift.event_status <> 'published' OR v_shift.status <> 'active' OR v_shift.ends_at <= now() THEN
      RAISE EXCEPTION 'Shift is not open for RSVP' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.rsvps r
      WHERE r.shift_id = p_rsvp_shift_id
        AND r.person_id = v_item.person_id
        AND r.org_id = p_org_id
        AND r.status <> 'cancelled'
    ) THEN
      SELECT COUNT(*)::integer INTO v_taken
      FROM public.rsvps r
      WHERE r.shift_id = p_rsvp_shift_id
        AND r.org_id = p_org_id
        AND r.status IN ('confirmed', 'attended', 'no_show');

      IF v_taken >= v_shift.capacity THEN
        RAISE EXCEPTION 'shift_full' USING ERRCODE = 'P0001';
      END IF;

      INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
      VALUES (p_org_id, v_session.target_event_id, p_rsvp_shift_id, v_item.person_id, 'confirmed');
      v_newly_inserted := 1;
    END IF;

    INSERT INTO public.event_manage_tokens (
      id, org_id, event_id, person_id, key_version, token_hash
    ) VALUES (
      p_manage_token_id, p_org_id, v_session.target_event_id, v_item.person_id, p_manage_key_ver, p_manage_hash
    );

    SELECT
      coalesce(jsonb_agg(r.shift_id ORDER BY s.starts_at ASC, r.shift_id ASC), '[]'::jsonb),
      coalesce(jsonb_agg(r.id ORDER BY s.starts_at ASC, r.shift_id ASC), '[]'::jsonb),
      coalesce(jsonb_agg(
        jsonb_build_object(
          'shift_id', s.id,
          'sequence', s.sequence,
          'starts_at', s.starts_at,
          'ends_at', s.ends_at
        )
        ORDER BY s.starts_at ASC, s.id ASC
      ), '[]'::jsonb)
    INTO v_shift_ids_json, v_rsvp_ids_json, v_shifts_json
    FROM public.rsvps r
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    WHERE r.org_id = p_org_id
      AND r.event_id = v_session.target_event_id
      AND r.person_id = v_item.person_id
      AND r.status <> 'cancelled';

    INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
    VALUES (
      p_org_id,
      v_item.person_id,
      v_session.target_event_id,
      CASE WHEN v_newly_inserted > 0 THEN 'confirm' ELSE 'confirm_resend' END,
      jsonb_build_object(
        'ics_method', 'REQUEST',
        'manage_token_id', p_manage_token_id,
        'shift_ids', v_shift_ids_json,
        'rsvp_ids', v_rsvp_ids_json,
        'shifts', v_shifts_json
      )
    )
    RETURNING id INTO v_outbox_id;
  END IF;

  -- Step 4: CRM activities, call_results insert, contactability updates & queue transitions
  IF v_session.session_type = 'volunteer_recruitment'
     AND p_disposition IN ('answered_positive', 'answered_neutral', 'answered_declined') THEN
    v_touch_title := CASE p_disposition
      WHEN 'answered_positive' THEN 'Recruitment call (positive)'
      WHEN 'answered_neutral' THEN 'Recruitment call (neutral)'
      ELSE 'Recruitment call (declined)'
    END;

    INSERT INTO public.supporter_activities (
      org_id, person_id, activity_type, status, occurred_on, fulfilled_on,
      title, notes, amount_cents, visibility, created_by, created_by_person_id
    ) VALUES (
      p_org_id, v_item.person_id, 'outreach_touch', 'completed', v_org_today, NULL,
      v_touch_title, v_notes, NULL, 'staff_only', p_actor_user_id, v_caller_person_id
    )
    RETURNING id INTO v_activity_id;
  ELSIF v_session.session_type = 'call_time' AND p_pledge_amount_cents IS NOT NULL THEN
    INSERT INTO public.supporter_activities (
      org_id, person_id, activity_type, status, occurred_on, fulfilled_on,
      title, notes, amount_cents, visibility, created_by, created_by_person_id
    ) VALUES (
      p_org_id, v_item.person_id, 'donation_pledge', 'planned', v_org_today, NULL,
      'Call time pledge', v_notes, p_pledge_amount_cents, 'staff_only', p_actor_user_id, v_caller_person_id
    )
    RETURNING id INTO v_activity_id;
  END IF;

  INSERT INTO public.call_results (
    org_id, session_id, session_type, queue_item_id, person_id,
    caller_user_id, caller_person_id, script_version_id, idempotency_key,
    disposition, notes, callback_at, pledge_amount_cents, rsvp_shift_id,
    supporter_activity_id
  ) VALUES (
    p_org_id, v_session.id, v_session.session_type, v_item.id, v_item.person_id,
    p_actor_user_id, v_caller_person_id, v_script_version_id, p_idempotency_key,
    p_disposition, v_notes, p_callback_at, p_pledge_amount_cents, p_rsvp_shift_id,
    v_activity_id
  )
  RETURNING * INTO v_result;

  v_new_attempts := v_item.attempt_count + 1;

  IF p_disposition = 'do_not_call' THEN
    UPDATE public.people
    SET do_not_call = true,
        do_not_call_at = coalesce(do_not_call_at, now())
    WHERE id = v_item.person_id AND org_id = p_org_id;

    v_next_status := 'dnc_suppressed';
    v_next_not_before := NULL;

    -- Cascade DNC suppression across ALL pending/leased org queue items for this person
    UPDATE public.call_queue_items
    SET status = 'dnc_suppressed',
        leased_by = NULL,
        lease_expires_at = NULL,
        not_before = NULL
    WHERE org_id = p_org_id
      AND person_id = v_item.person_id
      AND id <> v_item.id
      AND status IN ('pending', 'leased');
  ELSIF p_disposition = 'wrong_number' THEN
    UPDATE public.people
    SET bad_phone = true
    WHERE id = v_item.person_id AND org_id = p_org_id;

    v_next_status := 'completed';
    v_next_not_before := NULL;
  ELSIF p_disposition = 'callback' THEN
    -- One grace attempt: requeue while attempt_count <= max_attempts
    IF v_new_attempts <= v_session.max_attempts THEN
      v_next_status := 'pending';
      v_next_not_before := p_callback_at;
    ELSE
      v_next_status := 'completed';
      v_next_not_before := NULL;
    END IF;
  ELSIF p_disposition IN ('no_answer', 'left_voicemail') THEN
    IF v_new_attempts < v_session.max_attempts THEN
      v_next_status := 'pending';
      v_next_not_before := now() + interval '24 hours';
    ELSE
      v_next_status := 'completed';
      v_next_not_before := NULL;
    END IF;
  ELSE
    v_next_status := 'completed';
    v_next_not_before := NULL;
  END IF;

  UPDATE public.call_queue_items
  SET status = v_next_status,
      leased_by = NULL,
      lease_expires_at = NULL,
      not_before = v_next_not_before,
      attempt_count = v_new_attempts,
      last_disposition = p_disposition
  WHERE id = v_item.id AND org_id = p_org_id;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'call_result.recorded',
    'call_result',
    v_result.id,
    jsonb_build_object(
      'session_id', v_session.id,
      'session_type', v_session.session_type,
      'disposition', p_disposition,
      'has_pledge', p_pledge_amount_cents IS NOT NULL,
      'has_rsvp', p_rsvp_shift_id IS NOT NULL
    )
  );

  RETURN jsonb_build_object(
    'status', 'recorded',
    'result', to_jsonb(v_result),
    'outbox_id', v_outbox_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_call_result(
  uuid, uuid, text, uuid, text, text, text, timestamptz, integer, uuid, uuid, text, smallint
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_call_result(
  uuid, uuid, text, uuid, text, text, text, timestamptz, integer, uuid, uuid, text, smallint
) TO service_role;

-- RPC 10: get_call_session_summary (staff read incl. platform_admin aal2; financial auth for call_time)
CREATE OR REPLACE FUNCTION public.get_call_session_summary(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_session_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_session public.call_sessions;
  v_is_plat boolean;
  v_role text;
  v_queue jsonb;
  v_dispositions jsonb;
  v_total_attempts integer;
  v_rsvps_booked integer := 0;
  v_total_pledged_cents bigint := NULL;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session
  FROM public.call_sessions s
  WHERE s.id = p_session_id
    AND s.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Call session not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_actor_user_id
  ) AND coalesce(p_actor_aal, '') = 'aal2'
  INTO v_is_plat;

  IF NOT v_is_plat THEN
    SELECT m.role INTO v_role
    FROM public.memberships m
    WHERE m.org_id = p_org_id
      AND m.user_id = p_actor_user_id
      AND m.role IN ('admin', 'organizer');

    IF v_role IS NULL THEN
      RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;
    IF v_role = 'admin' AND coalesce(p_actor_aal, '') <> 'aal2' THEN
      RAISE EXCEPTION 'MFA required' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_session.session_type = 'call_time' AND NOT coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  ) THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for call time'
      USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'pending', COUNT(*) FILTER (WHERE q.status = 'pending')::integer,
    'leased', COUNT(*) FILTER (WHERE q.status = 'leased')::integer,
    'completed', COUNT(*) FILTER (WHERE q.status = 'completed')::integer,
    'skipped', COUNT(*) FILTER (WHERE q.status = 'skipped')::integer,
    'dnc_suppressed', COUNT(*) FILTER (WHERE q.status = 'dnc_suppressed')::integer,
    'total', COUNT(*)::integer
  )
  INTO v_queue
  FROM public.call_queue_items q
  WHERE q.session_id = p_session_id
    AND q.org_id = p_org_id;

  SELECT
    COUNT(*)::integer,
    coalesce(
      (
        SELECT jsonb_object_agg(d.disposition, d.cnt)
        FROM (
          SELECT cr2.disposition, COUNT(*)::integer AS cnt
          FROM public.call_results cr2
          WHERE cr2.session_id = p_session_id
            AND cr2.org_id = p_org_id
          GROUP BY cr2.disposition
        ) d
      ),
      '{}'::jsonb
    ),
    COUNT(*) FILTER (WHERE cr.rsvp_shift_id IS NOT NULL)::integer,
    CASE
      WHEN v_session.session_type = 'call_time'
        THEN coalesce(SUM(cr.pledge_amount_cents), 0)::bigint
      ELSE NULL
    END
  INTO v_total_attempts, v_dispositions, v_rsvps_booked, v_total_pledged_cents
  FROM public.call_results cr
  WHERE cr.session_id = p_session_id
    AND cr.org_id = p_org_id;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'session_type', v_session.session_type,
    'status', v_session.status,
    'queue', v_queue,
    'total_attempts', coalesce(v_total_attempts, 0),
    'dispositions', v_dispositions,
    'rsvps_booked', CASE WHEN v_session.session_type = 'volunteer_recruitment' THEN coalesce(v_rsvps_booked, 0) ELSE NULL END,
    'total_pledged_cents', v_total_pledged_cents
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_call_session_summary(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_call_session_summary(uuid, uuid, text, uuid)
  TO service_role;

-- RPC 11: create_shift_debrief
CREATE OR REPLACE FUNCTION public.create_shift_debrief(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_debrief_date date,
  p_turnout_vibe text,
  p_issue_tags text[] DEFAULT '{}'::text[],
  p_issue_notes text DEFAULT '',
  p_turf_blockers text DEFAULT '',
  p_standout_volunteers text DEFAULT '',
  p_general_notes text DEFAULT '',
  p_ward_precinct text DEFAULT NULL,
  p_field_log_id uuid DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
  p_shift_id uuid DEFAULT NULL
)
RETURNS public.shift_debriefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_org_today date;
  v_debrief public.shift_debriefs;
  v_clean_tags text[];
BEGIN
  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, 'volunteer_recruitment', true, false
  );

  SELECT o.timezone INTO v_org_tz FROM public.orgs o WHERE o.id = p_org_id;
  v_org_today := (now() AT TIME ZONE v_org_tz)::date;

  IF p_debrief_date IS NULL OR p_debrief_date > v_org_today THEN
    RAISE EXCEPTION 'debrief_date cannot be in the future' USING ERRCODE = '22023';
  END IF;

  IF p_shift_id IS NOT NULL AND p_event_id IS NULL THEN
    RAISE EXCEPTION 'shift_id requires event_id' USING ERRCODE = '22023';
  END IF;

  IF p_field_log_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.field_log fl WHERE fl.id = p_field_log_id AND fl.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Field log entry not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_shift_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.shifts s
    WHERE s.id = p_shift_id AND s.event_id = p_event_id AND s.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Shift not found for event' USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(array_agg(DISTINCT t ORDER BY t), '{}'::text[])
  INTO v_clean_tags
  FROM unnest(coalesce(p_issue_tags, '{}'::text[])) AS t;

  INSERT INTO public.shift_debriefs (
    org_id, author_user_id, field_log_id, event_id, shift_id,
    debrief_date, ward_precinct, turnout_vibe, issue_tags,
    issue_notes, turf_blockers, standout_volunteers, general_notes
  ) VALUES (
    p_org_id, p_actor_user_id, p_field_log_id, p_event_id, p_shift_id,
    p_debrief_date, NULLIF(trim(coalesce(p_ward_precinct, '')), ''), p_turnout_vibe, v_clean_tags,
    coalesce(p_issue_notes, ''), coalesce(p_turf_blockers, ''),
    coalesce(p_standout_volunteers, ''), coalesce(p_general_notes, '')
  )
  RETURNING * INTO v_debrief;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'shift_debrief.created',
    'shift_debrief',
    v_debrief.id,
    jsonb_build_object('debrief_date', v_debrief.debrief_date, 'turnout_vibe', v_debrief.turnout_vibe)
  );

  RETURN v_debrief;
END;
$$;

REVOKE ALL ON FUNCTION public.create_shift_debrief(
  uuid, uuid, text, date, text, text[], text, text, text, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shift_debrief(
  uuid, uuid, text, date, text, text[], text, text, text, text, text, uuid, uuid, uuid
) TO service_role;

-- RPC 12: update_shift_debrief
CREATE OR REPLACE FUNCTION public.update_shift_debrief(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_debrief_id uuid,
  p_debrief_date date,
  p_turnout_vibe text,
  p_issue_tags text[] DEFAULT '{}'::text[],
  p_issue_notes text DEFAULT '',
  p_turf_blockers text DEFAULT '',
  p_standout_volunteers text DEFAULT '',
  p_general_notes text DEFAULT '',
  p_ward_precinct text DEFAULT NULL,
  p_field_log_id uuid DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
  p_shift_id uuid DEFAULT NULL
)
RETURNS public.shift_debriefs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role text;
  v_org_tz text;
  v_org_today date;
  v_debrief public.shift_debriefs;
  v_clean_tags text[];
BEGIN
  v_role := private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, 'volunteer_recruitment', true, false
  );

  SELECT * INTO v_debrief
  FROM public.shift_debriefs sd
  WHERE sd.id = p_debrief_id
    AND sd.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift debrief not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_role <> 'admin' AND v_debrief.author_user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'Organizers may only edit their own shift debriefs'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.timezone INTO v_org_tz FROM public.orgs o WHERE o.id = p_org_id;
  v_org_today := (now() AT TIME ZONE v_org_tz)::date;

  IF p_debrief_date IS NULL OR p_debrief_date > v_org_today THEN
    RAISE EXCEPTION 'debrief_date cannot be in the future' USING ERRCODE = '22023';
  END IF;

  IF p_shift_id IS NOT NULL AND p_event_id IS NULL THEN
    RAISE EXCEPTION 'shift_id requires event_id' USING ERRCODE = '22023';
  END IF;

  IF p_field_log_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.field_log fl WHERE fl.id = p_field_log_id AND fl.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Field log entry not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_shift_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.shifts s
    WHERE s.id = p_shift_id AND s.event_id = p_event_id AND s.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Shift not found for event' USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(array_agg(DISTINCT t ORDER BY t), '{}'::text[])
  INTO v_clean_tags
  FROM unnest(coalesce(p_issue_tags, '{}'::text[])) AS t;

  UPDATE public.shift_debriefs
  SET field_log_id = p_field_log_id,
      event_id = p_event_id,
      shift_id = p_shift_id,
      debrief_date = p_debrief_date,
      ward_precinct = NULLIF(trim(coalesce(p_ward_precinct, '')), ''),
      turnout_vibe = p_turnout_vibe,
      issue_tags = v_clean_tags,
      issue_notes = coalesce(p_issue_notes, ''),
      turf_blockers = coalesce(p_turf_blockers, ''),
      standout_volunteers = coalesce(p_standout_volunteers, ''),
      general_notes = coalesce(p_general_notes, '')
  WHERE id = v_debrief.id
    AND org_id = p_org_id
  RETURNING * INTO v_debrief;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'shift_debrief.updated',
    'shift_debrief',
    v_debrief.id,
    jsonb_build_object('debrief_date', v_debrief.debrief_date, 'turnout_vibe', v_debrief.turnout_vibe)
  );

  RETURN v_debrief;
END;
$$;

REVOKE ALL ON FUNCTION public.update_shift_debrief(
  uuid, uuid, text, uuid, date, text, text[], text, text, text, text, text, uuid, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_shift_debrief(
  uuid, uuid, text, uuid, date, text, text[], text, text, text, text, text, uuid, uuid, uuid
) TO service_role;

-- RPC 13: delete_shift_debrief (admin aal2 only)
CREATE OR REPLACE FUNCTION public.delete_shift_debrief(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_debrief_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted_id uuid;
BEGIN
  PERFORM private.require_calling_staff_actor(
    p_org_id, p_actor_user_id, p_actor_aal, 'volunteer_recruitment', true, true
  );

  DELETE FROM public.shift_debriefs sd
  WHERE sd.id = p_debrief_id
    AND sd.org_id = p_org_id
  RETURNING sd.id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Shift debrief not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'shift_debrief.deleted',
    'shift_debrief',
    v_deleted_id,
    '{}'::jsonb
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_shift_debrief(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_shift_debrief(uuid, uuid, text, uuid)
  TO service_role;

-- Upgraded RPC: get_weekly_digest_stats (same 1-arg signature; appends zero-PII debriefs + recruitment calls)
CREATE OR REPLACE FUNCTION public.get_weekly_digest_stats(
  p_org_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_agg jsonb;
  v_org_tz text;
  v_today date;
  v_wp_configured boolean := false;
  v_wp_settings jsonb := NULL;
  v_last_7d jsonb;
  v_upcoming_7d jsonb;
  v_last_7d_debriefs jsonb;
  v_last_7d_volunteer_calls jsonb;
BEGIN
  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  v_agg := public.get_win_plan_aggregates(p_org_id, NULL);
  v_today := (v_agg ->> 'today_date')::date;

  SELECT
    true,
    jsonb_build_object(
      'election_date', w.election_date,
      'campaign_start_date', w.campaign_start_date,
      'registered_voters', w.registered_voters,
      'expected_turnout_pct', w.expected_turnout_pct,
      'win_threshold_pct', w.win_threshold_pct,
      'baseline_support_pct', w.baseline_support_pct,
      'target_contact_rate', w.target_contact_rate,
      'target_support_id_rate', w.target_support_id_rate,
      'target_contacts_per_shift', w.target_contacts_per_shift,
      'support_id_buffer', w.support_id_buffer
    )
  INTO v_wp_configured, v_wp_settings
  FROM public.win_plan_settings w
  WHERE w.org_id = p_org_id;

  IF NOT FOUND THEN
    v_wp_configured := false;
    v_wp_settings := NULL;
  END IF;

  SELECT jsonb_build_object(
    'entries_count', COUNT(*)::integer,
    'volunteers_attended', COALESCE(SUM(fl.volunteers_attended), 0)::integer,
    'attempts', COALESCE(SUM(fl.attempts), 0)::integer,
    'contacts', COALESCE(SUM(fl.contacts), 0)::integer,
    'support_ids', COALESCE(SUM(fl.support_ids), 0)::integer
  )
  INTO v_last_7d
  FROM public.field_log fl
  WHERE fl.org_id = p_org_id
    AND fl.activity_date BETWEEN (v_today - 6) AND v_today;

  SELECT jsonb_build_object(
    'events_count', COUNT(DISTINCT s.event_id)::integer,
    'shift_count', COUNT(DISTINCT s.id)::integer,
    'confirmed_rsvp_count', COUNT(r.id) FILTER (WHERE r.status IN ('confirmed', 'attended'))::integer
  )
  INTO v_upcoming_7d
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
    AND s.starts_at <= now() + interval '7 days';

  -- Provably zero-PII debrief summary: counts, turnout vibes, and top 5 controlled issue_tags ONLY
  SELECT jsonb_build_object(
    'debrief_count', COUNT(*)::integer,
    'vibe_counts', jsonb_build_object(
      'strong', COUNT(*) FILTER (WHERE sd.turnout_vibe = 'strong')::integer,
      'steady', COUNT(*) FILTER (WHERE sd.turnout_vibe = 'steady')::integer,
      'tough', COUNT(*) FILTER (WHERE sd.turnout_vibe = 'tough')::integer
    ),
    'top_issue_tags', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object('tag', t.tag, 'count', t.cnt)
          ORDER BY t.cnt DESC, t.tag ASC
        )
        FROM (
          SELECT tag, COUNT(*)::integer AS cnt
          FROM public.shift_debriefs sd2
          CROSS JOIN LATERAL unnest(sd2.issue_tags) AS tag
          WHERE sd2.org_id = p_org_id
            AND sd2.debrief_date BETWEEN (v_today - 6) AND v_today
          GROUP BY tag
          ORDER BY cnt DESC, tag ASC
          LIMIT 5
        ) t
      ),
      '[]'::jsonb
    )
  )
  INTO v_last_7d_debriefs
  FROM public.shift_debriefs sd
  WHERE sd.org_id = p_org_id
    AND sd.debrief_date BETWEEN (v_today - 6) AND v_today;

  -- Strictly volunteer_recruitment calls ONLY (zero call_time data)
  SELECT jsonb_build_object(
    'attempts', COUNT(*)::integer,
    'connected', COUNT(*) FILTER (
      WHERE cr.disposition IN ('answered_positive', 'answered_neutral', 'answered_declined')
    )::integer,
    'rsvps_booked', COUNT(*) FILTER (WHERE cr.rsvp_shift_id IS NOT NULL)::integer
  )
  INTO v_last_7d_volunteer_calls
  FROM public.call_results cr
  WHERE cr.org_id = p_org_id
    AND cr.session_type = 'volunteer_recruitment'
    AND (cr.created_at AT TIME ZONE COALESCE(v_org_tz, 'UTC'))::date
        BETWEEN (v_today - 6) AND v_today;

  RETURN jsonb_build_object(
    'aggregates', v_agg,
    'win_plan_configured', v_wp_configured,
    'win_plan_settings', v_wp_settings,
    'last_7d_field_log', v_last_7d,
    'upcoming_7d', v_upcoming_7d,
    'last_7d_debriefs', v_last_7d_debriefs,
    'last_7d_volunteer_calls', v_last_7d_volunteer_calls
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_weekly_digest_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_weekly_digest_stats(uuid) TO service_role;
