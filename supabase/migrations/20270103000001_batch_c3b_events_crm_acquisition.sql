-- Batch C3b-1 Migration: Complete Events, Organizing CRM & Acquisition
-- Governing spec: docs/batch-c3b-events-crm-acquisition-spec.md (v1.0 Frozen) & AGENTS.md
--
-- Summary:
--   - Adds 3 public tables (38 -> 41): event_series, shift_waitlist_entries, event_hosts
--   - Alters events, shifts, people, rsvps, email_outbox, notification_log
--   - Updates public_events & public_shifts views (security_invoker=false, security_barrier=true)
--   - Adds private.promote_waitlist_for_shift (strict lock order, NO SKIP LOCKED)
--   - Updates create_or_update_rsvp, cancel_rsvp, change_rsvp_shifts,
--     cancel_supporter_rsvp_from_portal, reschedule_supporter_rsvp_from_portal,
--     cancel_shift, cancel_event, merge_supporter_people (DROP prior signatures before
--     adding defaulted parameters or changing RETURNS TABLE — zero overloads)
--   - Extends private.validate_segment_filter_spec, private.segment_matching_people,
--     list_saved_segments_with_counts, and list_org_supporters with single-pass set-based
--     engagement ladder CTE and starter-segment filter keys
--   - Adds 15 new SECURITY DEFINER RPCs (77 -> 92)

-- ---------------------------------------------------------------------------
-- 1. New tables & alterations to existing tables
-- ---------------------------------------------------------------------------

-- 1.1 public.event_series (org-staff SELECT via RLS)
CREATE TABLE public.event_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  client_request_id text CHECK (
    client_request_id IS NULL OR char_length(client_request_id) BETWEEN 8 AND 128
  ),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  recurrence_rule text NOT NULL CHECK (recurrence_rule IN ('weekly', 'biweekly', 'monthly')),
  monthly_rule text NOT NULL DEFAULT 'day_of_month_clamp' CHECK (
    monthly_rule IN ('day_of_month_clamp')
  ),
  occurrence_count smallint NOT NULL CHECK (occurrence_count BETWEEN 2 AND 26),
  local_start_time time NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 720),
  shift_template jsonb NOT NULL DEFAULT '[]'::jsonb,
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);

CREATE UNIQUE INDEX event_series_org_client_req_uidx
  ON public.event_series (org_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE TRIGGER trg_event_series_updated_at
  BEFORE UPDATE ON public.event_series
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.event_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_series FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_series FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.event_series TO authenticated;
GRANT ALL ON public.event_series TO service_role;

CREATE POLICY event_series_select_org_staff
  ON public.event_series
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- 1.2 Recurring series linkage + detachment tracking on public.events
ALTER TABLE public.events
  ADD COLUMN series_id uuid,
  ADD COLUMN occurrence_index smallint CHECK (
    occurrence_index IS NULL OR occurrence_index BETWEEN 1 AND 26
  ),
  ADD COLUMN series_detached_at timestamptz,
  ADD CONSTRAINT events_series_fk
    FOREIGN KEY (series_id, org_id)
    REFERENCES public.event_series(id, org_id)
    ON DELETE SET NULL (series_id);

CREATE UNIQUE INDEX events_series_occurrence_uidx
  ON public.events (series_id, occurrence_index)
  WHERE series_id IS NOT NULL;

CREATE INDEX events_org_series_idx
  ON public.events (org_id, series_id, occurrence_index)
  WHERE series_id IS NOT NULL;

-- 1.3 Per-shift waitlist opt-in on public.shifts
-- (NOTE: public.shifts already has shifts_id_event_id_org_id_key UNIQUE (id, event_id, org_id))
ALTER TABLE public.shifts
  ADD COLUMN waitlist_enabled boolean NOT NULL DEFAULT false;

-- 1.4 public.shift_waitlist_entries (org-staff SELECT via RLS)
CREATE TABLE public.shift_waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  person_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (
    status IN ('waiting', 'promoted', 'cancelled', 'expired')
  ),
  source_code text CHECK (source_code IS NULL OR char_length(source_code) <= 64),
  utm_source text CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  utm_medium text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  referrer_person_id uuid,
  promoted_rsvp_id uuid,
  promoted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (shift_id, event_id, org_id) REFERENCES public.shifts(id, event_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (referrer_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (referrer_person_id),
  FOREIGN KEY (promoted_rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE SET NULL (promoted_rsvp_id)
);

CREATE UNIQUE INDEX shift_waitlist_active_uidx
  ON public.shift_waitlist_entries (shift_id, person_id)
  WHERE status = 'waiting';

CREATE INDEX shift_waitlist_fifo_idx
  ON public.shift_waitlist_entries (shift_id, created_at ASC, id ASC)
  WHERE status = 'waiting';

CREATE TRIGGER trg_shift_waitlist_entries_updated_at
  BEFORE UPDATE ON public.shift_waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.shift_waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shift_waitlist_entries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.shift_waitlist_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.shift_waitlist_entries TO authenticated;
GRANT ALL ON public.shift_waitlist_entries TO service_role;

CREATE POLICY shift_waitlist_entries_select_org_staff
  ON public.shift_waitlist_entries
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- 1.5 public.event_hosts (server-only; zero client table privileges)
CREATE TABLE public.event_hosts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  person_id uuid NOT NULL,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  key_version smallint NOT NULL DEFAULT 1,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  walkin_count integer NOT NULL DEFAULT 0 CHECK (walkin_count >= 0 AND walkin_count <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX event_hosts_org_event_idx
  ON public.event_hosts (org_id, event_id)
  WHERE revoked_at IS NULL;

ALTER TABLE public.event_hosts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_hosts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_hosts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.event_hosts TO service_role;

-- 1.6 public.rsvps: engagement ladder index + idempotent host walk-in columns
ALTER TABLE public.rsvps
  ADD COLUMN walkin_host_id uuid,
  ADD COLUMN walkin_idempotency_key text CHECK (
    walkin_idempotency_key IS NULL OR char_length(walkin_idempotency_key) BETWEEN 8 AND 128
  ),
  ADD CONSTRAINT rsvps_walkin_host_org_fkey
    FOREIGN KEY (walkin_host_id, org_id)
    REFERENCES public.event_hosts(id, org_id)
    ON DELETE SET NULL (walkin_host_id);

CREATE INDEX IF NOT EXISTS rsvps_org_person_status_idx
  ON public.rsvps (org_id, person_id, status);

CREATE UNIQUE INDEX rsvps_walkin_host_idempotency_uidx
  ON public.rsvps (walkin_host_id, walkin_idempotency_key)
  WHERE walkin_host_id IS NOT NULL AND walkin_idempotency_key IS NOT NULL;

-- 1.7 Organizer follow-up tracking on public.people
ALTER TABLE public.people
  ADD COLUMN next_follow_up_at timestamptz,
  ADD COLUMN next_follow_up_note text CHECK (
    next_follow_up_note IS NULL OR char_length(trim(next_follow_up_note)) <= 500
  );

CREATE INDEX people_org_followup_idx
  ON public.people (org_id, next_follow_up_at ASC)
  WHERE next_follow_up_at IS NOT NULL;

CREATE INDEX people_org_owner_followup_idx
  ON public.people (org_id, owner_person_id, next_follow_up_at ASC)
  WHERE next_follow_up_at IS NOT NULL;

-- 1.8 email_outbox & notification_log kinds + nullable event_id for join_welcome
ALTER TABLE public.email_outbox
  ALTER COLUMN event_id DROP NOT NULL,
  DROP CONSTRAINT email_outbox_kind_check,
  ADD CONSTRAINT email_outbox_kind_check CHECK (
    kind IN (
      'confirm',
      'confirm_resend',
      'rsvp_changed',
      'rsvp_cancelled',
      'shift_changed',
      'shift_cancelled',
      'event_cancelled',
      'waitlist_joined',
      'waitlist_promoted',
      'join_welcome'
    )
  ),
  ADD CONSTRAINT email_outbox_event_id_kind_check CHECK (
    (kind = 'join_welcome' AND event_id IS NULL)
    OR (kind <> 'join_welcome' AND event_id IS NOT NULL)
  );

ALTER TABLE public.notification_log
  DROP CONSTRAINT notification_log_kind_check,
  ADD CONSTRAINT notification_log_kind_check CHECK (
    kind IN (
      'confirm',
      'confirm_resend',
      'rsvp_changed',
      'rsvp_cancelled',
      'shift_changed',
      'shift_cancelled',
      'event_cancelled',
      '24h',
      '2h',
      'post_shift_thanks',
      'missed_shift_reengage',
      'weekly_digest',
      'waitlist_joined',
      'waitlist_promoted',
      'join_welcome'
    )
  );

-- ---------------------------------------------------------------------------
-- 2. Updated public views (security_invoker = false, security_barrier = true)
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
  e.occurrence_index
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
INNER JOIN public.events e
  ON e.id = s.event_id
 AND e.org_id = s.org_id
INNER JOIN public.orgs o
  ON o.id = s.org_id
WHERE o.status = 'active'
  AND e.status = 'published'
  AND e.visibility = 'public';

GRANT SELECT ON public.public_events, public.public_shifts
  TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Private helpers: waitlist eligibility & deadlock-free FIFO promotion
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.shift_has_eligible_waitlist(
  p_org_id uuid,
  p_shift_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.shift_waitlist_entries w
    INNER JOIN public.people wp
      ON wp.id = w.person_id
     AND wp.org_id = w.org_id
    WHERE w.org_id = p_org_id
      AND w.shift_id = p_shift_id
      AND w.status = 'waiting'
      AND wp.do_not_contact = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.rsvps xr
        WHERE xr.org_id = w.org_id
          AND xr.shift_id = w.shift_id
          AND xr.person_id = w.person_id
          AND xr.status <> 'cancelled'
      )
  );
$$;

REVOKE ALL ON FUNCTION private.shift_has_eligible_waitlist(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.shift_has_eligible_waitlist(uuid, uuid)
  TO service_role;

-- Caller MUST already hold FOR UPDATE on public.shifts (ORDER BY id ASC).
-- Strict global lock order: shifts (held) -> people (id ASC) -> rsvps (id ASC) -> shift_waitlist_entries (id ASC).
-- NO SKIP LOCKED.
CREATE OR REPLACE FUNCTION private.promote_waitlist_for_shift(
  p_org_id uuid,
  p_shift_id uuid,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  promoted_count integer,
  promoted_outbox_ids uuid[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event_status text;
  v_shift public.shifts%ROWTYPE;
  v_active_count integer;
  v_open_slots integer;
  v_tokens jsonb := CASE
    WHEN p_preallocated_manage_tokens IS NOT NULL AND jsonb_typeof(p_preallocated_manage_tokens) = 'array'
      THEN p_preallocated_manage_tokens
    ELSE '[]'::jsonb
  END;
  v_token_idx integer := 0;
  v_token_count integer;
  v_candidate_ids uuid[];
  v_candidate_person_ids uuid[];
  v_cand record;
  v_person_dnc boolean;
  v_has_active_rsvp boolean;
  v_new_rsvp_id uuid;
  v_manage_token_id uuid;
  v_tok_obj jsonb;
  v_tok_id uuid;
  v_tok_hash text;
  v_tok_ver smallint;
  v_outbox_id uuid;
  v_promoted_count integer := 0;
  v_outbox_ids uuid[] := ARRAY[]::uuid[];
  v_guard_iters integer := 0;
BEGIN
  v_token_count := jsonb_array_length(v_tokens);

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 0, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.org_id = p_org_id;

  IF NOT FOUND
     OR v_shift.status <> 'active'
     OR v_shift.waitlist_enabled = false
     OR v_shift.starts_at <= clock_timestamp()
     OR v_shift.capacity IS NULL THEN
    RETURN QUERY SELECT 0, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_shift.event_id
    AND e.org_id = p_org_id;

  IF v_event_status IS DISTINCT FROM 'published' THEN
    RETURN QUERY SELECT 0, ARRAY[]::uuid[];
    RETURN;
  END IF;

  SELECT count(*)::int INTO v_active_count
  FROM public.rsvps r
  WHERE r.org_id = p_org_id
    AND r.shift_id = p_shift_id
    AND r.status IN ('confirmed', 'attended', 'no_show');

  WHILE v_active_count < v_shift.capacity AND v_guard_iters < 50 LOOP
    v_guard_iters := v_guard_iters + 1;
    v_open_slots := GREATEST(1, v_shift.capacity - v_active_count);

    -- 1. Select waiting candidates WITHOUT row locks in strict FIFO order.
    SELECT
      coalesce(array_agg(c.id ORDER BY c.created_at ASC, c.id ASC), ARRAY[]::uuid[]),
      coalesce(array_agg(DISTINCT c.person_id), ARRAY[]::uuid[])
    INTO v_candidate_ids, v_candidate_person_ids
    FROM (
      SELECT w.id, w.person_id, w.created_at
      FROM public.shift_waitlist_entries w
      WHERE w.org_id = p_org_id
        AND w.shift_id = p_shift_id
        AND w.status = 'waiting'
      ORDER BY w.created_at ASC, w.id ASC
      LIMIT v_open_slots
    ) c;

    EXIT WHEN cardinality(v_candidate_ids) = 0;

    -- 2. Lock candidate people in id ASC order.
    PERFORM p.id
    FROM public.people p
    WHERE p.org_id = p_org_id
      AND p.id = ANY(v_candidate_person_ids)
    ORDER BY p.id ASC
    FOR UPDATE;

    -- 3. Lock any relevant rsvps for those candidates on this shift in id ASC order.
    PERFORM r.id
    FROM public.rsvps r
    WHERE r.org_id = p_org_id
      AND r.shift_id = p_shift_id
      AND r.person_id = ANY(v_candidate_person_ids)
    ORDER BY r.id ASC
    FOR UPDATE;

    -- 4. Lock candidate waitlist entries in id ASC order.
    PERFORM w.id
    FROM public.shift_waitlist_entries w
    WHERE w.org_id = p_org_id
      AND w.id = ANY(v_candidate_ids)
    ORDER BY w.id ASC
    FOR UPDATE;

    -- 5. Process locked batch in strict FIFO order.
    FOR v_cand IN
      SELECT w.*
      FROM public.shift_waitlist_entries w
      WHERE w.org_id = p_org_id
        AND w.id = ANY(v_candidate_ids)
        AND w.status = 'waiting'
      ORDER BY w.created_at ASC, w.id ASC
    LOOP
      EXIT WHEN v_active_count >= v_shift.capacity;

      SELECT p.do_not_contact INTO v_person_dnc
      FROM public.people p
      WHERE p.org_id = p_org_id
        AND p.id = v_cand.person_id;

      SELECT EXISTS (
        SELECT 1
        FROM public.rsvps r
        WHERE r.org_id = p_org_id
          AND r.shift_id = p_shift_id
          AND r.person_id = v_cand.person_id
          AND r.status <> 'cancelled'
      ) INTO v_has_active_rsvp;

      IF coalesce(v_person_dnc, true) OR v_has_active_rsvp THEN
        UPDATE public.shift_waitlist_entries
        SET status = 'cancelled',
            updated_at = now()
        WHERE id = v_cand.id
          AND org_id = p_org_id;
        CONTINUE;
      END IF;

      -- Insert confirmed RSVP inheriting attribution from the waitlist entry.
      INSERT INTO public.rsvps (
        org_id,
        event_id,
        shift_id,
        person_id,
        status,
        source_code,
        utm_source,
        utm_medium,
        utm_campaign,
        referrer_person_id
      ) VALUES (
        p_org_id,
        v_shift.event_id,
        p_shift_id,
        v_cand.person_id,
        'confirmed',
        v_cand.source_code,
        v_cand.utm_source,
        v_cand.utm_medium,
        v_cand.utm_campaign,
        v_cand.referrer_person_id
      )
      RETURNING id INTO v_new_rsvp_id;

      -- Reuse existing manage token for (event_id, person_id) or consume a preallocated token from Node.
      SELECT emt.id INTO v_manage_token_id
      FROM public.event_manage_tokens emt
      WHERE emt.org_id = p_org_id
        AND emt.event_id = v_shift.event_id
        AND emt.person_id = v_cand.person_id
      ORDER BY emt.created_at DESC
      LIMIT 1;

      IF v_manage_token_id IS NULL AND v_token_idx < v_token_count THEN
        v_tok_obj := v_tokens -> v_token_idx;
        v_token_idx := v_token_idx + 1;
        IF jsonb_typeof(v_tok_obj) = 'object'
           AND (v_tok_obj ? 'id')
           AND (v_tok_obj ? 'token_hash') THEN
          v_tok_id := (v_tok_obj ->> 'id')::uuid;
          v_tok_hash := nullif(btrim(v_tok_obj ->> 'token_hash'), '');
          v_tok_ver := coalesce((v_tok_obj ->> 'key_version')::smallint, 1);
          IF v_tok_id IS NOT NULL AND v_tok_hash IS NOT NULL THEN
            INSERT INTO public.event_manage_tokens (
              id, org_id, event_id, person_id, key_version, token_hash
            ) VALUES (
              v_tok_id, p_org_id, v_shift.event_id, v_cand.person_id, v_tok_ver, v_tok_hash
            )
            ON CONFLICT DO NOTHING;

            SELECT emt.id INTO v_manage_token_id
            FROM public.event_manage_tokens emt
            WHERE emt.id = v_tok_id
              AND emt.org_id = p_org_id;
          END IF;
        END IF;
      END IF;

      UPDATE public.shift_waitlist_entries
      SET status = 'promoted',
          promoted_rsvp_id = v_new_rsvp_id,
          promoted_at = now(),
          updated_at = now()
      WHERE id = v_cand.id
        AND org_id = p_org_id;

      INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
      VALUES (
        p_org_id,
        v_cand.person_id,
        v_shift.event_id,
        'waitlist_promoted',
        jsonb_build_object(
          'ics_method', 'REQUEST',
          'manage_token_id', v_manage_token_id,
          'shift_id', p_shift_id,
          'rsvp_id', v_new_rsvp_id,
          'shift_ids', jsonb_build_array(p_shift_id),
          'rsvp_ids', jsonb_build_array(v_new_rsvp_id),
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

      v_active_count := v_active_count + 1;
      v_promoted_count := v_promoted_count + 1;
      v_outbox_ids := array_append(v_outbox_ids, v_outbox_id);
    END LOOP;
  END LOOP;

  RETURN QUERY SELECT v_promoted_count, v_outbox_ids;
END;
$$;

REVOKE ALL ON FUNCTION private.promote_waitlist_for_shift(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.promote_waitlist_for_shift(uuid, uuid, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Updated existing RPCs (DROP prior exact signature before changing args/returns)
-- ---------------------------------------------------------------------------

-- 4.1 create_or_update_rsvp (same 10-arg signature; adds anti-line-jumping check)
CREATE OR REPLACE FUNCTION public.create_or_update_rsvp(
  p_org_id uuid,
  p_event_id uuid,
  p_person_id uuid,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_manage_token_id uuid,
  p_manage_hash text,
  p_manage_key_ver smallint,
  p_person_input jsonb,
  p_shift_ids uuid[]
)
RETURNS TABLE (
  outcome text,
  outbox_id uuid,
  person_id uuid,
  manage_token_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event_status text;
  v_first_name text;
  v_last_name text;
  v_email text;
  v_phone text;
  v_source_code text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_referral_code text;
  v_referrer_person_id uuid;
  v_requested_count integer;
  v_distinct_count integer;
  v_locked_count integer;
  v_shift record;
  v_taken integer;
  v_any_full boolean := false;
  v_existing_person_id uuid;
  v_has_existing_active boolean := false;
  v_person_id uuid;
  v_resend_token_id uuid;
  v_outbox_id uuid;
  v_newly_inserted integer := 0;
  v_shift_id uuid;
  v_shift_ids_json jsonb;
  v_rsvp_ids_json jsonb;
  v_shifts_json jsonb;
BEGIN
  IF p_shift_ids IS NULL OR cardinality(p_shift_ids) = 0 THEN
    RAISE EXCEPTION 'At least one shift_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_requested_count := cardinality(p_shift_ids);
  SELECT count(DISTINCT s_id)::int INTO v_distinct_count
  FROM unnest(p_shift_ids) AS s_id;

  IF v_distinct_count <> v_requested_count THEN
    RAISE EXCEPTION 'Duplicate shift IDs are not allowed'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_first_name := btrim(coalesce(p_person_input ->> 'first_name', ''));
  v_last_name := btrim(coalesce(p_person_input ->> 'last_name', ''));
  v_email := lower(btrim(coalesce(p_person_input ->> 'email', '')));
  v_phone := nullif(btrim(coalesce(p_person_input ->> 'phone', '')), '');

  IF v_first_name = '' OR v_last_name = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_source_code := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'source_code', ''), '[[:cntrl:]]', '', 'g')), 64), '');
  v_utm_source := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_source', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_medium := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_medium', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_campaign := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_campaign', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_referral_code := lower(btrim(regexp_replace(coalesce(p_person_input ->> 'referral_code', ''), '[[:cntrl:]]', '', 'g')));
  IF v_referral_code !~ '^[a-z0-9]{8,24}$' THEN
    v_referral_code := NULL;
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = p_event_id
    AND e.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_event_status <> 'published' THEN
    RAISE EXCEPTION 'Event is not accepting RSVPs'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Lock requested shifts in deterministic sorted id order (level 3).
  SELECT count(*)::int INTO v_locked_count
  FROM (
    SELECT s.id
    FROM public.shifts s
    WHERE s.id = ANY(p_shift_ids)
      AND s.event_id = p_event_id
      AND s.org_id = p_org_id
    ORDER BY s.id ASC
    FOR UPDATE
  ) locked;

  IF v_locked_count <> v_requested_count THEN
    RAISE EXCEPTION 'One or more shifts do not belong to this event'
      USING ERRCODE = 'no_data_found';
  END IF;

  FOR v_shift IN
    SELECT s.id, s.status, s.ends_at, s.capacity, s.waitlist_enabled
    FROM public.shifts s
    WHERE s.id = ANY(p_shift_ids)
      AND s.event_id = p_event_id
      AND s.org_id = p_org_id
    ORDER BY s.id ASC
  LOOP
    IF v_shift.status <> 'active' THEN
      RAISE EXCEPTION 'Cannot RSVP to a cancelled shift'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_shift.ends_at <= now() THEN
      RAISE EXCEPTION 'Cannot RSVP to a shift that has already ended'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_shift.capacity IS NOT NULL THEN
      SELECT count(*)::int INTO v_taken
      FROM public.rsvps r
      WHERE r.shift_id = v_shift.id
        AND r.org_id = p_org_id
        AND r.status IN ('confirmed', 'attended', 'no_show');

      IF v_taken >= v_shift.capacity THEN
        v_any_full := true;
      ELSIF v_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(p_org_id, v_shift.id) THEN
        -- Anti-line-jumping: prevent direct RSVP from bypassing eligible FIFO waitlist entries.
        RAISE EXCEPTION 'shift_waitlist_active'
          USING ERRCODE = 'P0001';
      END IF;
    ELSIF v_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(p_org_id, v_shift.id) THEN
      RAISE EXCEPTION 'shift_waitlist_active'
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  -- Lock existing person (level 4).
  SELECT p.id INTO v_existing_person_id
  FROM public.people p
  WHERE p.org_id = p_org_id
    AND lower(p.email) = v_email
  FOR UPDATE;

  IF v_any_full THEN
    IF v_existing_person_id IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.rsvps r
        WHERE r.org_id = p_org_id
          AND r.event_id = p_event_id
          AND r.person_id = v_existing_person_id
          AND r.status <> 'cancelled'
      ) INTO v_has_existing_active;

      IF v_has_existing_active THEN
        SELECT emt.id INTO v_resend_token_id
        FROM public.event_manage_tokens emt
        WHERE emt.org_id = p_org_id
          AND emt.event_id = p_event_id
          AND emt.person_id = v_existing_person_id
        ORDER BY emt.created_at DESC
        LIMIT 1;

        IF v_resend_token_id IS NULL THEN
          INSERT INTO public.event_manage_tokens (
            id, org_id, event_id, person_id, key_version, token_hash
          ) VALUES (
            p_manage_token_id, p_org_id, p_event_id, v_existing_person_id, p_manage_key_ver, p_manage_hash
          );
          v_resend_token_id := p_manage_token_id;
        END IF;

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
          AND r.event_id = p_event_id
          AND r.person_id = v_existing_person_id
          AND r.status <> 'cancelled';

        INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
        VALUES (
          p_org_id,
          v_existing_person_id,
          p_event_id,
          'confirm_resend',
          jsonb_build_object(
            'ics_method', 'REQUEST',
            'manage_token_id', v_resend_token_id,
            'shift_ids', v_shift_ids_json,
            'rsvp_ids', v_rsvp_ids_json,
            'shifts', v_shifts_json
          )
        )
        RETURNING id INTO v_outbox_id;
      END IF;
    END IF;

    RETURN QUERY SELECT 'shift_full'::text, v_outbox_id, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  IF v_referral_code IS NOT NULL THEN
    SELECT rp.id INTO v_referrer_person_id
    FROM public.people rp
    WHERE rp.org_id = p_org_id
      AND rp.referral_code = v_referral_code;

    IF v_referrer_person_id IS NULL THEN
      SELECT pra.person_id INTO v_referrer_person_id
      FROM public.person_referral_aliases pra
      WHERE pra.org_id = p_org_id
        AND pra.referral_code = v_referral_code;
    END IF;

    IF v_referrer_person_id = p_person_id
       OR (v_existing_person_id IS NOT NULL AND v_referrer_person_id = v_existing_person_id) THEN
      v_referrer_person_id := NULL;
    END IF;
  END IF;

  INSERT INTO public.people (
    id,
    org_id,
    first_name,
    last_name,
    email,
    phone,
    reminders_opt_out,
    sms_consent,
    unsubscribe_key_version,
    unsubscribe_token_hash,
    source_code,
    utm_source,
    utm_medium,
    utm_campaign,
    referrer_person_id
  ) VALUES (
    p_person_id,
    p_org_id,
    v_first_name,
    v_last_name,
    v_email,
    v_phone,
    false,
    false,
    p_unsub_key_ver,
    p_unsub_hash,
    v_source_code,
    v_utm_source,
    v_utm_medium,
    v_utm_campaign,
    v_referrer_person_id
  )
  ON CONFLICT (org_id, lower(email)) DO UPDATE
    SET phone = COALESCE(public.people.phone, EXCLUDED.phone)
  RETURNING id INTO v_person_id;

  IF v_referrer_person_id = v_person_id THEN
    v_referrer_person_id := NULL;
  END IF;

  FOR v_shift_id IN SELECT unnest(p_shift_ids) AS id ORDER BY id ASC
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.rsvps r
      WHERE r.shift_id = v_shift_id
        AND r.person_id = v_person_id
        AND r.org_id = p_org_id
        AND r.status <> 'cancelled'
    ) THEN
      INSERT INTO public.rsvps (
        org_id, event_id, shift_id, person_id, status,
        source_code, utm_source, utm_medium, utm_campaign, referrer_person_id
      ) VALUES (
        p_org_id, p_event_id, v_shift_id, v_person_id, 'confirmed',
        v_source_code, v_utm_source, v_utm_medium, v_utm_campaign, v_referrer_person_id
      );
      v_newly_inserted := v_newly_inserted + 1;
    END IF;
  END LOOP;

  INSERT INTO public.event_manage_tokens (
    id, org_id, event_id, person_id, key_version, token_hash
  ) VALUES (
    p_manage_token_id, p_org_id, p_event_id, v_person_id, p_manage_key_ver, p_manage_hash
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
    AND r.event_id = p_event_id
    AND r.person_id = v_person_id
    AND r.status <> 'cancelled';

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    p_org_id,
    v_person_id,
    p_event_id,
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

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_person_id, p_manage_token_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_or_update_rsvp(uuid, uuid, uuid, text, smallint, uuid, text, smallint, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_or_update_rsvp(uuid, uuid, uuid, text, smallint, uuid, text, smallint, jsonb, uuid[])
  TO service_role;

-- 4.2 cancel_rsvp (DROP prior 3-arg signature to prevent overload)
DROP FUNCTION public.cancel_rsvp(text, smallint, uuid);

CREATE FUNCTION public.cancel_rsvp(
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
SET search_path = pg_catalog, public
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

  IF NOT FOUND OR v_org_status <> 'active' THEN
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

  -- Promote waiting volunteers in FIFO order if seat was freed.
  PERFORM private.promote_waitlist_for_shift(
    v_token.org_id,
    v_shift.id,
    p_preallocated_manage_tokens
  );

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_rsvp(text, smallint, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_rsvp(text, smallint, uuid, jsonb)
  TO service_role;

-- 4.3 change_rsvp_shifts (DROP prior 3-arg signature to prevent overload)
DROP FUNCTION public.change_rsvp_shifts(text, smallint, uuid[]);

CREATE FUNCTION public.change_rsvp_shifts(
  p_manage_token_hash text,
  p_min_key_ver smallint,
  p_target_shift_ids uuid[],
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  outcome text,
  outbox_id uuid,
  active_shift_ids uuid[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_token public.event_manage_tokens%ROWTYPE;
  v_org_status text;
  v_event_status text;
  v_max_ends_at timestamptz;
  v_target_count integer;
  v_distinct_count integer;
  v_union_ids uuid[];
  v_existing_active_ids uuid[];
  v_valid_target_count integer;
  v_shift record;
  v_taken integer;
  v_cancelled_shifts_json jsonb := '[]'::jsonb;
  v_freed_shift_ids uuid[] := ARRAY[]::uuid[];
  v_shift_ids_json jsonb;
  v_rsvp_ids_json jsonb;
  v_shifts_json jsonb;
  v_active_ids uuid[];
  v_outbox_id uuid;
  v_shift_id uuid;
BEGIN
  IF p_target_shift_ids IS NULL OR cardinality(p_target_shift_ids) = 0 THEN
    RAISE EXCEPTION 'At least one target shift is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_target_count := cardinality(p_target_shift_ids);
  SELECT count(DISTINCT s_id)::int INTO v_distinct_count
  FROM unnest(p_target_shift_ids) AS s_id;
  IF v_distinct_count <> v_target_count THEN
    RAISE EXCEPTION 'Duplicate shift IDs are not allowed'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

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

  IF NOT FOUND OR v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is unavailable'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_token.event_id
    AND e.org_id = v_token.org_id;

  IF NOT FOUND OR v_event_status <> 'published' THEN
    RAISE EXCEPTION 'Event is not accepting RSVP changes'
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

  SELECT coalesce(array_agg(r.shift_id ORDER BY r.shift_id ASC), ARRAY[]::uuid[])
  INTO v_existing_active_ids
  FROM public.rsvps r
  WHERE r.org_id = v_token.org_id
    AND r.event_id = v_token.event_id
    AND r.person_id = v_token.person_id
    AND r.status <> 'cancelled';

  SELECT coalesce(array_agg(DISTINCT u_id ORDER BY u_id ASC), ARRAY[]::uuid[])
  INTO v_union_ids
  FROM (
    SELECT unnest(p_target_shift_ids) AS u_id
    UNION
    SELECT unnest(v_existing_active_ids) AS u_id
  ) u;

  -- Global Lock Hierarchy: shifts (3) -> people (4) -> rsvps (6) -> shift_waitlist_entries (7)
  PERFORM s.id
  FROM public.shifts s
  WHERE s.id = ANY(v_union_ids)
    AND s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id
  ORDER BY s.id ASC
  FOR UPDATE;

  PERFORM 1
  FROM public.people p
  WHERE p.id = v_token.person_id
    AND p.org_id = v_token.org_id
  FOR UPDATE;

  SELECT count(*)::int INTO v_valid_target_count
  FROM public.shifts s
  WHERE s.id = ANY(p_target_shift_ids)
    AND s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id;

  IF v_valid_target_count <> v_target_count THEN
    RAISE EXCEPTION 'One or more target shifts do not belong to this event'
      USING ERRCODE = 'no_data_found';
  END IF;

  FOR v_shift IN
    SELECT s.id, s.status, s.ends_at, s.capacity, s.waitlist_enabled
    FROM public.shifts s
    WHERE s.id = ANY(p_target_shift_ids)
      AND s.event_id = v_token.event_id
      AND s.org_id = v_token.org_id
      AND NOT (s.id = ANY(v_existing_active_ids))
    ORDER BY s.id ASC
  LOOP
    IF v_shift.status <> 'active' THEN
      RAISE EXCEPTION 'Cannot switch to a cancelled shift'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_shift.ends_at <= now() THEN
      RAISE EXCEPTION 'Cannot switch to a shift that has already ended'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_shift.capacity IS NOT NULL THEN
      SELECT count(*)::int INTO v_taken
      FROM public.rsvps r
      WHERE r.shift_id = v_shift.id
        AND r.org_id = v_token.org_id
        AND r.status IN ('confirmed', 'attended', 'no_show');

      IF v_taken >= v_shift.capacity THEN
        RETURN QUERY SELECT 'shift_full'::text, NULL::uuid, v_existing_active_ids;
        RETURN;
      ELSIF v_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(v_token.org_id, v_shift.id) THEN
        RAISE EXCEPTION 'shift_waitlist_active'
          USING ERRCODE = 'P0001';
      END IF;
    ELSIF v_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(v_token.org_id, v_shift.id) THEN
      RAISE EXCEPTION 'shift_waitlist_active'
        USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  WITH cancelled_rows AS (
    UPDATE public.rsvps r
    SET status = 'cancelled',
        updated_at = now()
    FROM public.shifts s
    WHERE r.shift_id = s.id
      AND r.event_id = s.event_id
      AND r.org_id = s.org_id
      AND r.org_id = v_token.org_id
      AND r.event_id = v_token.event_id
      AND r.person_id = v_token.person_id
      AND r.status = 'confirmed'
      AND NOT (r.shift_id = ANY(p_target_shift_ids))
    RETURNING r.id AS rsvp_id, s.id AS shift_id, s.sequence, s.starts_at, s.ends_at
  )
  SELECT
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'shift_id', c.shift_id,
          'rsvp_id', c.rsvp_id,
          'sequence', c.sequence,
          'starts_at', c.starts_at,
          'ends_at', c.ends_at
        )
        ORDER BY c.starts_at ASC, c.shift_id ASC
      ),
      '[]'::jsonb
    ),
    coalesce(array_agg(DISTINCT c.shift_id ORDER BY c.shift_id ASC), ARRAY[]::uuid[])
  INTO v_cancelled_shifts_json, v_freed_shift_ids
  FROM cancelled_rows c;

  FOR v_shift_id IN
    SELECT unnest(p_target_shift_ids) AS id ORDER BY id ASC
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.rsvps r
      WHERE r.shift_id = v_shift_id
        AND r.person_id = v_token.person_id
        AND r.org_id = v_token.org_id
        AND r.status <> 'cancelled'
    ) THEN
      INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
      VALUES (v_token.org_id, v_token.event_id, v_shift_id, v_token.person_id, 'confirmed');
    END IF;
  END LOOP;

  SELECT
    coalesce(array_agg(r.shift_id ORDER BY s.starts_at ASC, r.shift_id ASC), ARRAY[]::uuid[]),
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
  INTO v_active_ids, v_shift_ids_json, v_rsvp_ids_json, v_shifts_json
  FROM public.rsvps r
  INNER JOIN public.shifts s
    ON s.id = r.shift_id
   AND s.event_id = r.event_id
   AND s.org_id = r.org_id
  WHERE r.org_id = v_token.org_id
    AND r.event_id = v_token.event_id
    AND r.person_id = v_token.person_id
    AND r.status <> 'cancelled';

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    v_token.org_id,
    v_token.person_id,
    v_token.event_id,
    'rsvp_changed',
    jsonb_build_object(
      'ics_method', 'REQUEST',
      'manage_token_id', v_token.id,
      'shift_ids', v_shift_ids_json,
      'rsvp_ids', v_rsvp_ids_json,
      'shifts', v_shifts_json,
      'cancelled_shifts', v_cancelled_shifts_json
    )
  )
  RETURNING id INTO v_outbox_id;

  -- Promote waiting volunteers on any freed shifts (already locked in id ASC order).
  IF cardinality(v_freed_shift_ids) > 0 THEN
    FOR v_shift_id IN SELECT unnest(v_freed_shift_ids) AS id ORDER BY id ASC
    LOOP
      PERFORM private.promote_waitlist_for_shift(
        v_token.org_id,
        v_shift_id,
        p_preallocated_manage_tokens
      );
    END LOOP;
  END IF;

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_active_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.change_rsvp_shifts(text, smallint, uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_rsvp_shifts(text, smallint, uuid[], jsonb)
  TO service_role;

-- 4.4 cancel_supporter_rsvp_from_portal (DROP prior 3-arg signature to prevent overload)
DROP FUNCTION public.cancel_supporter_rsvp_from_portal(uuid, uuid, uuid);

CREATE FUNCTION public.cancel_supporter_rsvp_from_portal(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_rsvp_id uuid,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  outcome text,
  outbox_id uuid,
  cancelled_rsvp_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_person_id uuid;
  v_shift_id uuid;
  v_shift public.shifts;
  v_rsvp public.rsvps;
  v_outbox_id uuid;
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
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  SELECT pa.person_id INTO v_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id;

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'No linked supporter account for this organization' USING ERRCODE = '42501';
  END IF;

  SELECT r.shift_id INTO v_shift_id
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = p_org_id
    AND r.person_id = v_person_id;

  IF v_shift_id IS NULL THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;

  -- 1. Lock shift (3)
  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = v_shift_id AND s.org_id = p_org_id
  FOR UPDATE;

  -- 2. Lock person (4)
  PERFORM 1
  FROM public.people p
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  -- 3. Lock RSVP (6)
  SELECT * INTO v_rsvp
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = p_org_id
    AND r.person_id = v_person_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_rsvp.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed RSVPs can be cancelled' USING ERRCODE = 'P0001';
  END IF;

  IF v_shift.status <> 'active' THEN
    RAISE EXCEPTION 'Shift is not active' USING ERRCODE = 'P0001';
  END IF;

  IF v_shift.starts_at <= now() THEN
    RAISE EXCEPTION 'Cannot cancel a shift that has already started' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.rsvps
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = v_rsvp.id AND org_id = p_org_id;

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    p_org_id,
    v_person_id,
    v_rsvp.event_id,
    'rsvp_cancelled',
    jsonb_build_object(
      'ics_method', 'CANCEL',
      'manage_token_id', NULL,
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

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'supporter.portal_rsvp_cancelled',
    'rsvp',
    v_rsvp.id,
    jsonb_build_object('event_id', v_rsvp.event_id, 'shift_id', v_shift.id)
  );

  PERFORM private.promote_waitlist_for_shift(
    p_org_id,
    v_shift.id,
    p_preallocated_manage_tokens
  );

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_supporter_rsvp_from_portal(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_supporter_rsvp_from_portal(uuid, uuid, uuid, jsonb)
  TO service_role;

-- 4.5 reschedule_supporter_rsvp_from_portal (DROP prior 7-arg signature)
DROP FUNCTION public.reschedule_supporter_rsvp_from_portal(uuid, uuid, uuid, uuid, uuid, text, smallint);

CREATE FUNCTION public.reschedule_supporter_rsvp_from_portal(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_rsvp_id uuid,
  p_target_shift_id uuid,
  p_manage_token_id uuid,
  p_manage_hash text,
  p_manage_key_ver smallint,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  outcome text,
  outbox_id uuid,
  cancelled_rsvp_id uuid,
  new_rsvp_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_person_id uuid;
  v_current_shift_id uuid;
  v_event_id uuid;
  v_event_status text;
  v_old_shift public.shifts;
  v_target_shift public.shifts;
  v_rsvp public.rsvps;
  v_taken integer;
  v_new_rsvp_id uuid;
  v_outbox_id uuid;
  v_shift_ids_json jsonb;
  v_rsvp_ids_json jsonb;
  v_shifts_json jsonb;
  v_cancelled_shifts_json jsonb;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_target_shift_id IS NULL OR p_manage_token_id IS NULL
     OR nullif(btrim(coalesce(p_manage_hash, '')), '') IS NULL
     OR p_manage_key_ver IS NULL THEN
    RAISE EXCEPTION 'Target shift and manage token parameters are required' USING ERRCODE = '22023';
  END IF;

  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  SELECT pa.person_id INTO v_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id;

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'No linked supporter account for this organization' USING ERRCODE = '42501';
  END IF;

  SELECT r.shift_id, r.event_id INTO v_current_shift_id, v_event_id
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = p_org_id
    AND r.person_id = v_person_id;

  IF v_current_shift_id IS NULL THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_current_shift_id = p_target_shift_id THEN
    RAISE EXCEPTION 'Target shift must differ from current shift' USING ERRCODE = '22023';
  END IF;

  -- Global Lock Hierarchy: shifts (3, ORDER BY id ASC) -> people (4) -> rsvps (6)
  PERFORM s.id
  FROM public.shifts s
  WHERE s.org_id = p_org_id
    AND s.id IN (v_current_shift_id, p_target_shift_id)
  ORDER BY s.id ASC
  FOR UPDATE;

  SELECT * INTO v_old_shift
  FROM public.shifts s
  WHERE s.id = v_current_shift_id AND s.org_id = p_org_id;

  SELECT * INTO v_target_shift
  FROM public.shifts s
  WHERE s.id = p_target_shift_id
    AND s.org_id = p_org_id
    AND s.event_id = v_event_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target shift not found for this event' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM public.people p
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  SELECT * INTO v_rsvp
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = p_org_id
    AND r.person_id = v_person_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_event_id AND e.org_id = p_org_id;

  IF v_event_status <> 'published' THEN
    RAISE EXCEPTION 'Event is not accepting RSVP changes' USING ERRCODE = 'P0001';
  END IF;

  IF v_rsvp.status <> 'confirmed' THEN
    RAISE EXCEPTION 'Only confirmed RSVPs can be rescheduled' USING ERRCODE = 'P0001';
  END IF;

  IF v_old_shift.status <> 'active' OR v_old_shift.starts_at <= now() THEN
    RAISE EXCEPTION 'Current shift can no longer be rescheduled' USING ERRCODE = 'P0001';
  END IF;

  IF v_target_shift.status <> 'active' OR v_target_shift.starts_at <= now() THEN
    RAISE EXCEPTION 'Target shift is not available' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.rsvps r
    WHERE r.org_id = p_org_id
      AND r.shift_id = p_target_shift_id
      AND r.person_id = v_person_id
      AND r.status <> 'cancelled'
  ) THEN
    RAISE EXCEPTION 'already_rsvped_target_shift' USING ERRCODE = 'P0001';
  END IF;

  IF v_target_shift.capacity IS NOT NULL THEN
    SELECT count(*)::int INTO v_taken
    FROM public.rsvps r
    WHERE r.shift_id = p_target_shift_id
      AND r.org_id = p_org_id
      AND r.status IN ('confirmed', 'attended', 'no_show');

    IF v_taken >= v_target_shift.capacity THEN
      RETURN QUERY SELECT 'shift_full'::text, NULL::uuid, NULL::uuid, NULL::uuid;
      RETURN;
    ELSIF v_target_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(p_org_id, p_target_shift_id) THEN
      RAISE EXCEPTION 'shift_waitlist_active' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_target_shift.waitlist_enabled AND private.shift_has_eligible_waitlist(p_org_id, p_target_shift_id) THEN
    RAISE EXCEPTION 'shift_waitlist_active' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.rsvps
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = v_rsvp.id AND org_id = p_org_id;

  INSERT INTO public.rsvps (
    org_id, event_id, shift_id, person_id, status,
    source_code, utm_source, utm_medium, utm_campaign, referrer_person_id
  ) VALUES (
    p_org_id, v_event_id, p_target_shift_id, v_person_id, 'confirmed',
    v_rsvp.source_code, v_rsvp.utm_source, v_rsvp.utm_medium, v_rsvp.utm_campaign, v_rsvp.referrer_person_id
  )
  RETURNING id INTO v_new_rsvp_id;

  INSERT INTO public.event_manage_tokens (
    id, org_id, event_id, person_id, key_version, token_hash
  ) VALUES (
    p_manage_token_id, p_org_id, v_event_id, v_person_id, p_manage_key_ver, p_manage_hash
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
    AND r.event_id = v_event_id
    AND r.person_id = v_person_id
    AND r.status <> 'cancelled';

  v_cancelled_shifts_json := jsonb_build_array(
    jsonb_build_object(
      'shift_id', v_old_shift.id,
      'rsvp_id', v_rsvp.id,
      'sequence', v_old_shift.sequence,
      'starts_at', v_old_shift.starts_at,
      'ends_at', v_old_shift.ends_at
    )
  );

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    p_org_id,
    v_person_id,
    v_event_id,
    'rsvp_changed',
    jsonb_build_object(
      'ics_method', 'REQUEST',
      'manage_token_id', p_manage_token_id,
      'shift_ids', v_shift_ids_json,
      'rsvp_ids', v_rsvp_ids_json,
      'shifts', v_shifts_json,
      'cancelled_shifts', v_cancelled_shifts_json
    )
  )
  RETURNING id INTO v_outbox_id;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'supporter.portal_rsvp_rescheduled',
    'rsvp',
    v_new_rsvp_id,
    jsonb_build_object(
      'event_id', v_event_id,
      'cancelled_rsvp_id', v_rsvp.id,
      'old_shift_id', v_old_shift.id,
      'new_shift_id', p_target_shift_id
    )
  );

  PERFORM private.promote_waitlist_for_shift(
    p_org_id,
    v_old_shift.id,
    p_preallocated_manage_tokens
  );

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id, v_new_rsvp_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_supporter_rsvp_from_portal(uuid, uuid, uuid, uuid, uuid, text, smallint, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_supporter_rsvp_from_portal(uuid, uuid, uuid, uuid, uuid, text, smallint, jsonb)
  TO service_role;

-- 4.6 cancel_shift (close waiting waitlist entries FIRST to suppress promotion)
CREATE OR REPLACE FUNCTION public.cancel_shift(
  p_org_id uuid,
  p_shift_id uuid
)
RETURNS TABLE (
  shift_id uuid,
  sequence integer,
  cancelled_rsvp_count integer,
  queued_outbox_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_shift public.shifts%ROWTYPE;
  v_new_sequence integer;
  v_cancelled_count integer := 0;
  v_queued_count integer := 0;
BEGIN
  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_shift.status = 'cancelled' THEN
    RAISE EXCEPTION 'Shift is already cancelled'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Close waiting waitlist entries FIRST before cancelling shift/RSVPs.
  UPDATE public.shift_waitlist_entries w
  SET status = 'cancelled',
      updated_at = now()
  WHERE w.org_id = p_org_id
    AND w.shift_id = p_shift_id
    AND w.status = 'waiting';

  UPDATE public.shifts
  SET status = 'cancelled',
      sequence = public.shifts.sequence + 1
  WHERE id = p_shift_id
    AND org_id = p_org_id
  RETURNING public.shifts.sequence INTO v_new_sequence;

  IF v_shift.ends_at > now() THEN
    WITH inserted AS (
      INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
      SELECT
        p_org_id,
        r.person_id,
        v_shift.event_id,
        'shift_cancelled',
        jsonb_build_object(
          'ics_method', 'CANCEL',
          'manage_token_id', (
            SELECT emt.id
            FROM public.event_manage_tokens emt
            WHERE emt.org_id = p_org_id
              AND emt.event_id = v_shift.event_id
              AND emt.person_id = r.person_id
            ORDER BY emt.created_at DESC
            LIMIT 1
          ),
          'shift_ids', jsonb_build_array(p_shift_id),
          'rsvp_ids', jsonb_build_array(r.id),
          'shifts', jsonb_build_array(
            jsonb_build_object(
              'shift_id', p_shift_id,
              'sequence', v_new_sequence,
              'starts_at', v_shift.starts_at,
              'ends_at', v_shift.ends_at
            )
          )
        )
      FROM public.rsvps r
      WHERE r.shift_id = p_shift_id
        AND r.org_id = p_org_id
        AND r.status = 'confirmed'
      ORDER BY r.created_at ASC, r.id ASC
      RETURNING 1
    )
    SELECT count(*)::int INTO v_queued_count FROM inserted;

    WITH updated_rsvps AS (
      UPDATE public.rsvps r
      SET status = 'cancelled',
          updated_at = now()
      WHERE r.shift_id = p_shift_id
        AND r.org_id = p_org_id
        AND r.status = 'confirmed'
      RETURNING 1
    )
    SELECT count(*)::int INTO v_cancelled_count FROM updated_rsvps;
  END IF;

  RETURN QUERY SELECT p_shift_id, v_new_sequence, v_cancelled_count, v_queued_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_shift(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_shift(uuid, uuid) TO service_role;

-- 4.7 cancel_event (close waiting waitlist entries FIRST to suppress promotion)
CREATE OR REPLACE FUNCTION public.cancel_event(
  p_org_id uuid,
  p_event_id uuid
)
RETURNS TABLE (
  event_id uuid,
  cancelled_shift_count integer,
  cancelled_rsvp_count integer,
  queued_outbox_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event public.events%ROWTYPE;
  v_cancelled_shifts integer := 0;
  v_cancelled_rsvps integer := 0;
  v_queued_outbox integer := 0;
BEGIN
  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_event
  FROM public.events e
  WHERE e.id = p_event_id
    AND e.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_event.status = 'cancelled' THEN
    RAISE EXCEPTION 'Event is already cancelled'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Lock active shifts deterministically (level 3) BEFORE waitlist updates.
  PERFORM s.id
  FROM public.shifts s
  WHERE s.event_id = p_event_id
    AND s.org_id = p_org_id
    AND s.status = 'active'
  ORDER BY s.id ASC
  FOR UPDATE;

  -- Close all waiting waitlist entries FIRST before cancelling shifts/RSVPs.
  UPDATE public.shift_waitlist_entries w
  SET status = 'cancelled',
      updated_at = now()
  WHERE w.org_id = p_org_id
    AND w.event_id = p_event_id
    AND w.status = 'waiting';

  UPDATE public.events
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = p_event_id
    AND org_id = p_org_id;

  WITH cancelled_s AS (
    UPDATE public.shifts s
    SET status = 'cancelled',
        sequence = s.sequence + 1
    WHERE s.event_id = p_event_id
      AND s.org_id = p_org_id
      AND s.status = 'active'
    RETURNING s.id, s.sequence, s.starts_at, s.ends_at
  )
  SELECT count(*)::int INTO v_cancelled_shifts FROM cancelled_s;

  WITH future_confirmed AS (
    SELECT
      r.id AS rsvp_id,
      r.person_id,
      s.id AS shift_id,
      s.sequence,
      s.starts_at,
      s.ends_at
    FROM public.rsvps r
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    WHERE r.event_id = p_event_id
      AND r.org_id = p_org_id
      AND r.status = 'confirmed'
      AND s.ends_at > now()
  ),
  inserted_outbox AS (
    INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
    SELECT
      p_org_id,
      fc.person_id,
      p_event_id,
      'event_cancelled',
      jsonb_build_object(
        'ics_method', 'CANCEL',
        'manage_token_id', (
          SELECT emt.id
          FROM public.event_manage_tokens emt
          WHERE emt.org_id = p_org_id
            AND emt.event_id = p_event_id
            AND emt.person_id = fc.person_id
          ORDER BY emt.created_at DESC
          LIMIT 1
        ),
        'shift_ids', jsonb_agg(fc.shift_id ORDER BY fc.starts_at ASC, fc.shift_id ASC),
        'rsvp_ids', jsonb_agg(fc.rsvp_id ORDER BY fc.starts_at ASC, fc.shift_id ASC),
        'shifts', jsonb_agg(
          jsonb_build_object(
            'shift_id', fc.shift_id,
            'sequence', fc.sequence,
            'starts_at', fc.starts_at,
            'ends_at', fc.ends_at
          )
          ORDER BY fc.starts_at ASC, fc.shift_id ASC
        )
      )
    FROM future_confirmed fc
    GROUP BY fc.person_id
    RETURNING 1
  )
  SELECT count(*)::int INTO v_queued_outbox FROM inserted_outbox;

  WITH updated_rsvps AS (
    UPDATE public.rsvps r
    SET status = 'cancelled',
        updated_at = now()
    FROM public.shifts s
    WHERE r.shift_id = s.id
      AND r.event_id = s.event_id
      AND r.org_id = s.org_id
      AND r.event_id = p_event_id
      AND r.org_id = p_org_id
      AND r.status = 'confirmed'
      AND s.ends_at > now()
    RETURNING 1
  )
  SELECT count(*)::int INTO v_cancelled_rsvps FROM updated_rsvps;

  RETURN QUERY SELECT p_event_id, v_cancelled_shifts, v_cancelled_rsvps, v_queued_outbox;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_event(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_event(uuid, uuid) TO service_role;

-- 4.8 merge_supporter_people (DROP prior 6-arg signature; handles ALL 20 FKs referencing public.people)
DROP FUNCTION public.merge_supporter_people(uuid, uuid, text, uuid, uuid, jsonb);

CREATE FUNCTION public.merge_supporter_people(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_primary_person_id uuid,
  p_secondary_person_id uuid,
  p_field_overrides jsonb DEFAULT '{}'::jsonb,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_org_today date;
  v_overrides jsonb := coalesce(p_field_overrides, '{}'::jsonb);
  v_key text;
  v_allowed_keys text[] := ARRAY[
    'first_name',
    'last_name',
    'email',
    'phone',
    'preferred_language',
    'ward_precinct',
    'preferred_contact_method',
    'source_code',
    'owner_person_id',
    'external_ids'
  ];
  v_ext_overrides jsonb := '{}'::jsonb;
  v_ext_sys text;
  v_ext_choice text;
  v_primary public.people;
  v_secondary public.people;
  v_primary_acct_id uuid;
  v_secondary_acct_id uuid;
  v_surviving_email text;
  v_surviving_phone text;
  v_surviving_first text;
  v_surviving_last text;
  v_surviving_lang text;
  v_surviving_ward text;
  v_surviving_pcm text;
  v_surviving_source text;
  v_surviving_owner uuid;
  v_surviving_bad_email boolean;
  v_surviving_bad_phone boolean;
  v_surviving_dnc boolean;
  v_surviving_dnc_at timestamptz;
  v_surviving_dnc_call boolean;
  v_surviving_dnc_call_at timestamptz;
  v_surviving_rem_opt_out boolean;
  v_surviving_bcast_opt_out boolean;
  v_surviving_bcast_opt_out_at timestamptz;
  v_surviving_ref_code text;
  v_surviving_follow_up_at timestamptz;
  v_surviving_follow_up_note text;
  v_merged_skills text[];
  v_merged_availability text[];
  v_merged_interests text[];
  v_merged_notes text;
  v_rsvp_rec record;
  v_wl_rec record;
  v_fs_rec record;
  v_ext_rec record;
  v_cqi_rec record;
  v_primary_cqi public.call_queue_items;
  v_new_cqi_id uuid;
  v_primary_rank integer;
  v_secondary_rank integer;
  v_merged_status text;
  v_merged_attempts smallint;
  v_merged_not_before timestamptz;
  v_merged_last_disp text;
  v_sec_clean_status text;
  v_discarded_ext jsonb := '[]'::jsonb;
  v_freed_shift_ids uuid[] := ARRAY[]::uuid[];
  v_shift_id uuid;
  v_moved_rsvps integer := 0;
  v_cancelled_rsvps integer := 0;
  v_moved_waitlist integer := 0;
  v_revoked_hosts integer := 0;
  v_moved_activities integer := 0;
  v_moved_calls integer := 0;
  v_moved_broadcasts integer := 0;
  v_moved_outbox integer := 0;
  v_moved_followups integer := 0;
  v_moved_tags integer := 0;
  v_moved_ext integer := 0;
  v_count integer := 0;
  v_primary_tag_count integer := 0;
  v_remaining_tag_slots integer := 0;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, true);

  IF p_primary_person_id IS NULL OR p_secondary_person_id IS NULL THEN
    RAISE EXCEPTION 'Both primary and secondary person IDs are required' USING ERRCODE = '22023';
  END IF;

  IF p_primary_person_id = p_secondary_person_id THEN
    RAISE EXCEPTION 'Cannot merge a person with themselves' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(v_overrides) <> 'object' THEN
    RAISE EXCEPTION 'p_field_overrides must be a JSON object' USING ERRCODE = '22023';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(v_overrides)
  LOOP
    IF NOT (v_key = ANY(v_allowed_keys)) THEN
      RAISE EXCEPTION 'Invalid field override key: %', v_key USING ERRCODE = '22023';
    END IF;
    IF v_key = 'external_ids' THEN
      IF jsonb_typeof(v_overrides -> 'external_ids') <> 'object' THEN
        RAISE EXCEPTION 'external_ids override must be an object' USING ERRCODE = '22023';
      END IF;
      v_ext_overrides := v_overrides -> 'external_ids';
      FOR v_ext_sys IN SELECT jsonb_object_keys(v_ext_overrides)
      LOOP
        IF v_ext_sys NOT IN ('van', 'actblue', 'action_network', 'ngp') THEN
          RAISE EXCEPTION 'Invalid external_ids system: %', v_ext_sys USING ERRCODE = '22023';
        END IF;
        IF jsonb_typeof(v_ext_overrides -> v_ext_sys) <> 'string'
           OR (v_ext_overrides ->> v_ext_sys) NOT IN ('primary', 'secondary') THEN
          RAISE EXCEPTION 'external_ids override values must be primary or secondary' USING ERRCODE = '22023';
        END IF;
      END LOOP;
    ELSE
      IF jsonb_typeof(v_overrides -> v_key) <> 'string'
         OR (v_overrides ->> v_key) NOT IN ('primary', 'secondary') THEN
        RAISE EXCEPTION 'Field override for % must be primary or secondary', v_key USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;
  v_org_today := (now() AT TIME ZONE v_org_tz)::date;

  -- -------------------------------------------------------------------------
  -- GLOBAL LOCK HIERARCHY:
  --   shifts (3) -> people (4) -> call_queue_items (5) -> rsvps (6)
  --   -> shift_waitlist_entries (7) -> child tables (8)
  -- -------------------------------------------------------------------------
  -- 1. Lock all shifts referenced by EITHER person's active rsvps OR shift_waitlist_entries.
  PERFORM s.id
  FROM public.shifts s
  WHERE s.org_id = p_org_id
    AND s.id IN (
      SELECT r.shift_id
      FROM public.rsvps r
      WHERE r.org_id = p_org_id
        AND r.person_id IN (p_primary_person_id, p_secondary_person_id)
        AND r.status <> 'cancelled'
      UNION
      SELECT w.shift_id
      FROM public.shift_waitlist_entries w
      WHERE w.org_id = p_org_id
        AND w.person_id IN (p_primary_person_id, p_secondary_person_id)
    )
  ORDER BY s.id ASC
  FOR UPDATE;

  -- 2. people (ORDER BY id ASC)
  PERFORM p.id
  FROM public.people p
  WHERE p.org_id = p_org_id
    AND p.id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY p.id ASC
  FOR UPDATE;

  SELECT * INTO v_primary
  FROM public.people p
  WHERE p.org_id = p_org_id AND p.id = p_primary_person_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Primary person not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_secondary
  FROM public.people p
  WHERE p.org_id = p_org_id AND p.id = p_secondary_person_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Secondary person not found' USING ERRCODE = 'P0002';
  END IF;

  -- 3. call_queue_items (ORDER BY id ASC)
  PERFORM cqi.id
  FROM public.call_queue_items cqi
  WHERE cqi.org_id = p_org_id
    AND cqi.person_id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY cqi.id ASC
  FOR UPDATE;

  -- 4. rsvps (ORDER BY id ASC)
  PERFORM r.id
  FROM public.rsvps r
  WHERE r.org_id = p_org_id
    AND r.person_id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY r.id ASC
  FOR UPDATE;

  -- 5. shift_waitlist_entries (ORDER BY id ASC)
  PERFORM w.id
  FROM public.shift_waitlist_entries w
  WHERE w.org_id = p_org_id
    AND w.person_id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY w.id ASC
  FOR UPDATE;

  -- 6. Child tables: person_accounts & event_hosts (ORDER BY id ASC)
  PERFORM pa.id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.person_id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY pa.id ASC
  FOR UPDATE;

  PERFORM eh.id
  FROM public.event_hosts eh
  WHERE eh.org_id = p_org_id
    AND eh.person_id = p_secondary_person_id
  ORDER BY eh.id ASC
  FOR UPDATE;

  -- Pre-flight conflict guards
  IF EXISTS (
    SELECT 1
    FROM public.call_queue_items cqi
    WHERE cqi.org_id = p_org_id
      AND cqi.person_id IN (p_primary_person_id, p_secondary_person_id)
      AND cqi.status = 'leased'
      AND cqi.lease_expires_at > now()
  ) THEN
    RAISE EXCEPTION 'active_call_lease' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.call_queue_items
  SET status = 'pending',
      leased_by = NULL,
      lease_expires_at = NULL
  WHERE org_id = p_org_id
    AND person_id IN (p_primary_person_id, p_secondary_person_id)
    AND status = 'leased'
    AND lease_expires_at <= now();

  SELECT pa.id INTO v_primary_acct_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id AND pa.person_id = p_primary_person_id;

  SELECT pa.id INTO v_secondary_acct_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id AND pa.person_id = p_secondary_person_id;

  IF v_primary_acct_id IS NOT NULL AND v_secondary_acct_id IS NOT NULL THEN
    RAISE EXCEPTION 'dual_portal_accounts' USING ERRCODE = 'P0001';
  END IF;

  v_surviving_email := CASE WHEN v_overrides ->> 'email' = 'secondary' THEN v_secondary.email ELSE v_primary.email END;
  v_surviving_bad_email := CASE WHEN v_overrides ->> 'email' = 'secondary' THEN v_secondary.bad_email ELSE v_primary.bad_email END;

  IF v_secondary_acct_id IS NOT NULL AND v_primary_acct_id IS NULL
     AND lower(v_secondary.email) <> lower(v_surviving_email) THEN
    RAISE EXCEPTION 'portal_email_mismatch' USING ERRCODE = 'P0001';
  END IF;

  v_surviving_phone := CASE WHEN v_overrides ->> 'phone' = 'secondary' THEN v_secondary.phone ELSE v_primary.phone END;
  v_surviving_bad_phone := CASE WHEN v_overrides ->> 'phone' = 'secondary' THEN v_secondary.bad_phone ELSE v_primary.bad_phone END;
  v_surviving_first := CASE WHEN v_overrides ->> 'first_name' = 'secondary' THEN v_secondary.first_name ELSE v_primary.first_name END;
  v_surviving_last := CASE WHEN v_overrides ->> 'last_name' = 'secondary' THEN v_secondary.last_name ELSE v_primary.last_name END;
  v_surviving_lang := CASE WHEN v_overrides ->> 'preferred_language' = 'secondary' THEN v_secondary.preferred_language ELSE v_primary.preferred_language END;
  v_surviving_ward := CASE WHEN v_overrides ->> 'ward_precinct' = 'secondary' THEN v_secondary.ward_precinct ELSE v_primary.ward_precinct END;
  v_surviving_pcm := CASE WHEN v_overrides ->> 'preferred_contact_method' = 'secondary' THEN v_secondary.preferred_contact_method ELSE v_primary.preferred_contact_method END;
  v_surviving_source := CASE WHEN v_overrides ->> 'source_code' = 'secondary' THEN v_secondary.source_code ELSE v_primary.source_code END;
  v_surviving_owner := CASE WHEN v_overrides ->> 'owner_person_id' = 'secondary' THEN v_secondary.owner_person_id ELSE v_primary.owner_person_id END;
  IF v_surviving_owner IN (p_primary_person_id, p_secondary_person_id) THEN
    v_surviving_owner := NULL;
  END IF;

  v_surviving_dnc := v_primary.do_not_contact OR v_secondary.do_not_contact;
  v_surviving_dnc_at := CASE
    WHEN v_surviving_dnc THEN coalesce(LEAST(v_primary.do_not_contact_at, v_secondary.do_not_contact_at), now())
    ELSE NULL
  END;

  v_surviving_dnc_call := v_primary.do_not_call OR v_secondary.do_not_call;
  v_surviving_dnc_call_at := CASE
    WHEN v_surviving_dnc_call THEN coalesce(LEAST(v_primary.do_not_call_at, v_secondary.do_not_call_at), now())
    ELSE NULL
  END;

  v_surviving_rem_opt_out := v_primary.reminders_opt_out OR v_secondary.reminders_opt_out;

  v_surviving_bcast_opt_out := v_primary.broadcast_opt_out OR v_secondary.broadcast_opt_out;
  v_surviving_bcast_opt_out_at := CASE
    WHEN v_surviving_bcast_opt_out THEN coalesce(LEAST(v_primary.broadcast_opt_out_at, v_secondary.broadcast_opt_out_at), now())
    ELSE NULL
  END;

  v_surviving_ref_code := coalesce(v_primary.referral_code, v_secondary.referral_code);

  -- Reconcile next_follow_up_at (LEAST of non-null) and next_follow_up_note (primary if non-null else secondary)
  v_surviving_follow_up_at := LEAST(v_primary.next_follow_up_at, v_secondary.next_follow_up_at);
  v_surviving_follow_up_note := coalesce(
    nullif(btrim(v_primary.next_follow_up_note), ''),
    nullif(btrim(v_secondary.next_follow_up_note), '')
  );

  SELECT coalesce(array_agg(v ORDER BY ord), '{}'::text[]) INTO v_merged_skills
  FROM (
    SELECT v, min(ord) AS ord
    FROM (
      SELECT val AS v, pos AS ord FROM unnest(v_primary.skills) WITH ORDINALITY AS t(val, pos)
      UNION ALL
      SELECT val AS v, 1000 + pos AS ord FROM unnest(v_secondary.skills) WITH ORDINALITY AS t(val, pos)
    ) s
    GROUP BY v
    ORDER BY min(ord) ASC
    LIMIT 20
  ) capped;
  v_merged_skills := private.normalize_supporter_text_array(v_merged_skills, 20);

  SELECT coalesce(array_agg(v ORDER BY ord), '{}'::text[]) INTO v_merged_availability
  FROM (
    SELECT v, min(ord) AS ord
    FROM (
      SELECT val AS v, pos AS ord FROM unnest(v_primary.availability) WITH ORDINALITY AS t(val, pos)
      UNION ALL
      SELECT val AS v, 1000 + pos AS ord FROM unnest(v_secondary.availability) WITH ORDINALITY AS t(val, pos)
    ) s
    GROUP BY v
    ORDER BY min(ord) ASC
    LIMIT 14
  ) capped;
  v_merged_availability := private.normalize_supporter_text_array(v_merged_availability, 14);

  SELECT coalesce(array_agg(v ORDER BY ord), '{}'::text[]) INTO v_merged_interests
  FROM (
    SELECT v, min(ord) AS ord
    FROM (
      SELECT val AS v, pos AS ord FROM unnest(v_primary.interests) WITH ORDINALITY AS t(val, pos)
      UNION ALL
      SELECT val AS v, 1000 + pos AS ord FROM unnest(v_secondary.interests) WITH ORDINALITY AS t(val, pos)
    ) s
    GROUP BY v
    ORDER BY min(ord) ASC
    LIMIT 20
  ) capped;
  v_merged_interests := private.normalize_supporter_text_array(v_merged_interests, 20);

  IF btrim(v_primary.notes) = '' THEN
    v_merged_notes := left(v_secondary.notes, 4000);
  ELSIF btrim(v_secondary.notes) = '' THEN
    v_merged_notes := left(v_primary.notes, 4000);
  ELSE
    v_merged_notes := left(
      v_primary.notes || E'\n\n[Merged ' || to_char(v_org_today, 'YYYY-MM-DD') || ']: ' || v_secondary.notes,
      4000
    );
  END IF;

  -- -------------------------------------------------------------------------
  -- Reconcile ALL 20 FKs referencing public.people
  -- -------------------------------------------------------------------------

  -- FK 1: rsvps(person_id, org_id)
  FOR v_rsvp_rec IN
    SELECT
      pr.id AS primary_rsvp_id,
      pr.shift_id,
      pr.status AS primary_status,
      sr.id AS secondary_rsvp_id,
      sr.status AS secondary_status
    FROM public.rsvps pr
    INNER JOIN public.rsvps sr
      ON sr.org_id = pr.org_id
     AND sr.shift_id = pr.shift_id
     AND sr.person_id = p_secondary_person_id
     AND sr.status <> 'cancelled'
    WHERE pr.org_id = p_org_id
      AND pr.person_id = p_primary_person_id
      AND pr.status <> 'cancelled'
  LOOP
    v_primary_rank := CASE v_rsvp_rec.primary_status
      WHEN 'attended' THEN 3 WHEN 'no_show' THEN 2 ELSE 1 END;
    v_secondary_rank := CASE v_rsvp_rec.secondary_status
      WHEN 'attended' THEN 3 WHEN 'no_show' THEN 2 ELSE 1 END;

    IF v_secondary_rank > v_primary_rank THEN
      UPDATE public.rsvps SET status = 'cancelled'
      WHERE id = v_rsvp_rec.primary_rsvp_id AND org_id = p_org_id;
    ELSE
      UPDATE public.rsvps SET status = 'cancelled'
      WHERE id = v_rsvp_rec.secondary_rsvp_id AND org_id = p_org_id;
    END IF;
    v_cancelled_rsvps := v_cancelled_rsvps + 1;
    IF NOT (v_rsvp_rec.shift_id = ANY(v_freed_shift_ids)) THEN
      v_freed_shift_ids := array_append(v_freed_shift_ids, v_rsvp_rec.shift_id);
    END IF;
  END LOOP;

  UPDATE public.rsvps
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_rsvps = ROW_COUNT;

  -- FK 2: event_manage_tokens(person_id, org_id) — revoke secondary tokens
  DELETE FROM public.event_manage_tokens
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;

  -- FK 3: email_outbox(person_id, org_id)
  IF lower(v_secondary.email) <> lower(v_surviving_email) THEN
    UPDATE public.email_outbox
    SET status = 'failed',
        last_error = 'person_merged',
        claim_expires_at = NULL
    WHERE org_id = p_org_id
      AND person_id = p_secondary_person_id
      AND status IN ('pending', 'claimed');
  END IF;

  UPDATE public.email_outbox
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_outbox = ROW_COUNT;

  -- FK 4: followup_sends(person_id, org_id)
  IF lower(v_secondary.email) <> lower(v_surviving_email) THEN
    UPDATE public.followup_sends
    SET status = 'failed',
        attempt_count = 3,
        last_error = 'person_merged'
    WHERE org_id = p_org_id
      AND person_id = p_secondary_person_id
      AND status IN ('claimed', 'failed');
  END IF;

  FOR v_fs_rec IN
    SELECT
      pf.id AS primary_fs_id,
      pf.status AS primary_status,
      pf.kind AS primary_kind,
      sf.id AS secondary_fs_id,
      sf.status AS secondary_status,
      sf.kind AS secondary_kind
    FROM public.followup_sends pf
    INNER JOIN public.followup_sends sf
      ON sf.org_id = pf.org_id
     AND sf.event_id = pf.event_id
     AND sf.shift_local_date = pf.shift_local_date
     AND sf.channel = pf.channel
     AND sf.person_id = p_secondary_person_id
    WHERE pf.org_id = p_org_id
      AND pf.person_id = p_primary_person_id
  LOOP
    v_primary_rank := CASE v_fs_rec.primary_status
      WHEN 'sent' THEN 4 WHEN 'unknown' THEN 3 WHEN 'claimed' THEN 2 ELSE 1 END;
    v_secondary_rank := CASE v_fs_rec.secondary_status
      WHEN 'sent' THEN 4 WHEN 'unknown' THEN 3 WHEN 'claimed' THEN 2 ELSE 1 END;

    IF v_secondary_rank > v_primary_rank
       OR (v_secondary_rank = v_primary_rank
           AND v_fs_rec.secondary_kind = 'post_shift_thanks'
           AND v_fs_rec.primary_kind <> 'post_shift_thanks') THEN
      DELETE FROM public.followup_sends WHERE id = v_fs_rec.primary_fs_id AND org_id = p_org_id;
    ELSE
      DELETE FROM public.followup_sends WHERE id = v_fs_rec.secondary_fs_id AND org_id = p_org_id;
    END IF;
  END LOOP;

  UPDATE public.followup_sends
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_followups = ROW_COUNT;

  -- FK 5: person_accounts(person_id, org_id)
  IF v_secondary_acct_id IS NOT NULL AND v_primary_acct_id IS NULL THEN
    UPDATE public.person_accounts
    SET person_id = p_primary_person_id
    WHERE id = v_secondary_acct_id AND org_id = p_org_id;
  END IF;

  -- FK 6: supporter_activities(person_id, org_id)
  UPDATE public.supporter_activities
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_activities = ROW_COUNT;

  -- FK 7: supporter_activities(created_by_person_id, org_id)
  UPDATE public.supporter_activities
  SET created_by_person_id = p_primary_person_id
  WHERE org_id = p_org_id AND created_by_person_id = p_secondary_person_id;

  -- FK 8: people(referrer_person_id, org_id)
  UPDATE public.people
  SET referrer_person_id = CASE WHEN id = p_primary_person_id THEN NULL ELSE p_primary_person_id END
  WHERE org_id = p_org_id AND referrer_person_id = p_secondary_person_id;

  -- FK 9: people(owner_person_id, org_id)
  UPDATE public.people
  SET owner_person_id = CASE WHEN id = p_primary_person_id THEN NULL ELSE p_primary_person_id END
  WHERE org_id = p_org_id AND owner_person_id = p_secondary_person_id;

  -- FK 10: rsvps(referrer_person_id, org_id)
  UPDATE public.rsvps
  SET referrer_person_id = p_primary_person_id
  WHERE org_id = p_org_id AND referrer_person_id = p_secondary_person_id;

  -- FK 11: person_external_ids(person_id, org_id)
  FOR v_ext_rec IN
    SELECT
      se.id AS sec_id,
      se.system,
      se.external_id AS sec_ext_id,
      pe.id AS pri_id,
      pe.external_id AS pri_ext_id
    FROM public.person_external_ids se
    LEFT JOIN public.person_external_ids pe
      ON pe.org_id = se.org_id
     AND pe.person_id = p_primary_person_id
     AND pe.system = se.system
    WHERE se.org_id = p_org_id
      AND se.person_id = p_secondary_person_id
  LOOP
    IF v_ext_rec.pri_id IS NULL THEN
      UPDATE public.person_external_ids
      SET person_id = p_primary_person_id
      WHERE id = v_ext_rec.sec_id AND org_id = p_org_id;
      v_moved_ext := v_moved_ext + 1;
    ELSE
      v_ext_choice := coalesce(v_ext_overrides ->> v_ext_rec.system, 'primary');
      IF v_ext_choice = 'secondary' THEN
        DELETE FROM public.person_external_ids WHERE id = v_ext_rec.pri_id AND org_id = p_org_id;
        UPDATE public.person_external_ids
        SET person_id = p_primary_person_id
        WHERE id = v_ext_rec.sec_id AND org_id = p_org_id;
        v_moved_ext := v_moved_ext + 1;
        v_discarded_ext := v_discarded_ext || jsonb_build_array(
          jsonb_build_object(
            'system', v_ext_rec.system,
            'discarded_sha256', encode(pg_catalog.sha256(convert_to(v_ext_rec.pri_ext_id, 'UTF8')), 'hex')
          )
        );
      ELSE
        DELETE FROM public.person_external_ids WHERE id = v_ext_rec.sec_id AND org_id = p_org_id;
        v_discarded_ext := v_discarded_ext || jsonb_build_array(
          jsonb_build_object(
            'system', v_ext_rec.system,
            'discarded_sha256', encode(pg_catalog.sha256(convert_to(v_ext_rec.sec_ext_id, 'UTF8')), 'hex')
          )
        );
      END IF;
    END IF;
  END LOOP;

  -- FK 12: person_tags(person_id, org_id)
  SELECT count(*)::int INTO v_primary_tag_count
  FROM public.person_tags pt
  WHERE pt.org_id = p_org_id AND pt.person_id = p_primary_person_id;

  v_remaining_tag_slots := GREATEST(0, 20 - v_primary_tag_count);
  IF v_remaining_tag_slots > 0 THEN
    INSERT INTO public.person_tags (org_id, person_id, tag_id, created_by)
    SELECT p_org_id, p_primary_person_id, st.tag_id, st.created_by
    FROM public.person_tags st
    WHERE st.org_id = p_org_id
      AND st.person_id = p_secondary_person_id
      AND NOT EXISTS (
        SELECT 1 FROM public.person_tags pt
        WHERE pt.org_id = p_org_id
          AND pt.person_id = p_primary_person_id
          AND pt.tag_id = st.tag_id
      )
    ORDER BY st.created_at ASC, st.tag_id ASC
    LIMIT v_remaining_tag_slots
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_moved_tags = ROW_COUNT;
  END IF;

  DELETE FROM public.person_tags
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;

  -- FK 13: call_queue_items(person_id, org_id) + call_results
  FOR v_cqi_rec IN
    SELECT *
    FROM public.call_queue_items cqi
    WHERE cqi.org_id = p_org_id
      AND cqi.person_id = p_secondary_person_id
    ORDER BY cqi.id ASC
  LOOP
    SELECT * INTO v_primary_cqi
    FROM public.call_queue_items cqi
    WHERE cqi.org_id = p_org_id
      AND cqi.session_id = v_cqi_rec.session_id
      AND cqi.person_id = p_primary_person_id;

    IF FOUND THEN
      v_primary_rank := CASE v_primary_cqi.status
        WHEN 'dnc_suppressed' THEN 4 WHEN 'completed' THEN 3 WHEN 'skipped' THEN 2 ELSE 1 END;
      v_secondary_rank := CASE v_cqi_rec.status
        WHEN 'dnc_suppressed' THEN 4 WHEN 'completed' THEN 3 WHEN 'skipped' THEN 2 ELSE 1 END;

      IF v_surviving_dnc OR v_surviving_dnc_call THEN
        v_merged_status := 'dnc_suppressed';
      ELSIF v_secondary_rank > v_primary_rank THEN
        v_merged_status := v_cqi_rec.status;
      ELSE
        v_merged_status := v_primary_cqi.status;
      END IF;

      v_merged_attempts := LEAST(32767, v_primary_cqi.attempt_count::int + v_cqi_rec.attempt_count::int)::smallint;
      v_merged_not_before := CASE
        WHEN v_merged_status = 'pending' THEN GREATEST(v_primary_cqi.not_before, v_cqi_rec.not_before)
        ELSE NULL
      END;
      v_merged_last_disp := CASE
        WHEN v_cqi_rec.updated_at > v_primary_cqi.updated_at THEN coalesce(v_cqi_rec.last_disposition, v_primary_cqi.last_disposition)
        ELSE coalesce(v_primary_cqi.last_disposition, v_cqi_rec.last_disposition)
      END;

      UPDATE public.call_queue_items
      SET status = v_merged_status,
          attempt_count = v_merged_attempts,
          not_before = v_merged_not_before,
          last_disposition = v_merged_last_disp
      WHERE id = v_primary_cqi.id AND org_id = p_org_id;

      UPDATE public.call_results
      SET queue_item_id = v_primary_cqi.id,
          person_id = p_primary_person_id
      WHERE org_id = p_org_id
        AND queue_item_id = v_cqi_rec.id;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      v_moved_calls := v_moved_calls + v_count;

      DELETE FROM public.call_queue_items
      WHERE id = v_cqi_rec.id AND org_id = p_org_id;
    ELSE
      v_sec_clean_status := CASE
        WHEN (v_surviving_dnc OR v_surviving_dnc_call) THEN 'dnc_suppressed'
        ELSE v_cqi_rec.status
      END;

      INSERT INTO public.call_queue_items (
        org_id,
        session_id,
        session_type,
        person_id,
        status,
        leased_by,
        lease_expires_at,
        not_before,
        attempt_count,
        last_disposition
      ) VALUES (
        p_org_id,
        v_cqi_rec.session_id,
        v_cqi_rec.session_type,
        p_primary_person_id,
        v_sec_clean_status,
        NULL,
        NULL,
        CASE WHEN v_sec_clean_status = 'pending' THEN v_cqi_rec.not_before ELSE NULL END,
        v_cqi_rec.attempt_count,
        v_cqi_rec.last_disposition
      )
      RETURNING id INTO v_new_cqi_id;

      UPDATE public.call_results
      SET queue_item_id = v_new_cqi_id,
          person_id = p_primary_person_id
      WHERE org_id = p_org_id
        AND queue_item_id = v_cqi_rec.id;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      v_moved_calls := v_moved_calls + v_count;

      DELETE FROM public.call_queue_items
      WHERE id = v_cqi_rec.id AND org_id = p_org_id;
    END IF;
  END LOOP;

  IF v_surviving_dnc OR v_surviving_dnc_call THEN
    UPDATE public.call_queue_items
    SET status = 'dnc_suppressed',
        not_before = NULL
    WHERE org_id = p_org_id
      AND person_id = p_primary_person_id
      AND status = 'pending';
  END IF;

  -- FK 14: call_results(caller_person_id, org_id)
  UPDATE public.call_results
  SET caller_person_id = p_primary_person_id
  WHERE org_id = p_org_id AND caller_person_id = p_secondary_person_id;

  -- FK 15: broadcast_sends(person_id, org_id)
  IF lower(v_secondary.email) <> lower(v_surviving_email) THEN
    UPDATE public.broadcast_sends
    SET status = 'cancelled',
        last_error = 'person_merged'
    WHERE org_id = p_org_id
      AND person_id = p_secondary_person_id
      AND status = 'pending';
  END IF;

  UPDATE public.broadcast_sends
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_broadcasts = ROW_COUNT;

  -- FK 16: person_unsubscribe_aliases(person_id, org_id)
  UPDATE public.person_unsubscribe_aliases
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;

  IF v_secondary.unsubscribe_token_hash <> v_primary.unsubscribe_token_hash THEN
    INSERT INTO public.person_unsubscribe_aliases (
      unsubscribe_token_hash, org_id, person_id, key_version
    ) VALUES (
      v_secondary.unsubscribe_token_hash, p_org_id, p_primary_person_id, v_secondary.unsubscribe_key_version
    )
    ON CONFLICT (unsubscribe_token_hash) DO NOTHING;
  END IF;

  -- FK 17: person_referral_aliases(person_id, org_id)
  UPDATE public.person_referral_aliases
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;

  IF v_secondary.referral_code IS NOT NULL
     AND v_primary.referral_code IS NOT NULL
     AND v_secondary.referral_code <> v_primary.referral_code THEN
    INSERT INTO public.person_referral_aliases (
      org_id, referral_code, person_id
    ) VALUES (
      p_org_id, v_secondary.referral_code, p_primary_person_id
    )
    ON CONFLICT (org_id, referral_code) DO NOTHING;
  END IF;

  -- FK 18 & 19: shift_waitlist_entries(person_id, org_id) and (referrer_person_id, org_id)
  -- Repoint referrer_person_id first (nulling self-reference on primary).
  UPDATE public.shift_waitlist_entries
  SET referrer_person_id = CASE WHEN person_id = p_primary_person_id THEN NULL ELSE p_primary_person_id END
  WHERE org_id = p_org_id AND referrer_person_id = p_secondary_person_id;

  -- Reconcile waiting entries on secondary against primary's waiting entries and active RSVPs.
  FOR v_wl_rec IN
    SELECT w.*
    FROM public.shift_waitlist_entries w
    WHERE w.org_id = p_org_id
      AND w.person_id = p_secondary_person_id
      AND w.status = 'waiting'
    ORDER BY w.id ASC
  LOOP
    IF EXISTS (
      SELECT 1
      FROM public.rsvps r
      WHERE r.org_id = p_org_id
        AND r.shift_id = v_wl_rec.shift_id
        AND r.person_id = p_primary_person_id
        AND r.status <> 'cancelled'
    ) THEN
      UPDATE public.shift_waitlist_entries
      SET status = 'cancelled',
          updated_at = now()
      WHERE id = v_wl_rec.id AND org_id = p_org_id;
    ELSIF EXISTS (
      SELECT 1
      FROM public.shift_waitlist_entries pw
      WHERE pw.org_id = p_org_id
        AND pw.shift_id = v_wl_rec.shift_id
        AND pw.person_id = p_primary_person_id
        AND pw.status = 'waiting'
    ) THEN
      UPDATE public.shift_waitlist_entries
      SET created_at = LEAST(created_at, v_wl_rec.created_at),
          updated_at = now()
      WHERE org_id = p_org_id
        AND shift_id = v_wl_rec.shift_id
        AND person_id = p_primary_person_id
        AND status = 'waiting';

      UPDATE public.shift_waitlist_entries
      SET status = 'cancelled',
          updated_at = now()
      WHERE id = v_wl_rec.id AND org_id = p_org_id;
    END IF;
  END LOOP;

  -- Cancel primary's own waiting entries if primary already holds an active RSVP on that shift.
  UPDATE public.shift_waitlist_entries pw
  SET status = 'cancelled',
      updated_at = now()
  WHERE pw.org_id = p_org_id
    AND pw.person_id = p_primary_person_id
    AND pw.status = 'waiting'
    AND EXISTS (
      SELECT 1
      FROM public.rsvps r
      WHERE r.org_id = p_org_id
        AND r.shift_id = pw.shift_id
        AND r.person_id = p_primary_person_id
        AND r.status <> 'cancelled'
    );

  UPDATE public.shift_waitlist_entries
  SET person_id = p_primary_person_id,
      referrer_person_id = CASE WHEN referrer_person_id = p_primary_person_id THEN NULL ELSE referrer_person_id END,
      updated_at = now()
  WHERE org_id = p_org_id AND person_id = p_secondary_person_id;
  GET DIAGNOSTICS v_moved_waitlist = ROW_COUNT;

  -- FK 20: event_hosts(person_id, org_id) — ALWAYS revoke secondary's active host tokens
  -- rather than silently transferring a live bearer credential to primary.
  UPDATE public.event_hosts
  SET revoked_at = coalesce(revoked_at, now())
  WHERE org_id = p_org_id
    AND person_id = p_secondary_person_id
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked_hosts = ROW_COUNT;

  UPDATE public.event_hosts
  SET person_id = p_primary_person_id
  WHERE org_id = p_org_id
    AND person_id = p_secondary_person_id;

  -- -------------------------------------------------------------------------
  -- Delete secondary BEFORE updating primary unique fields (zero collision)
  -- -------------------------------------------------------------------------
  DELETE FROM public.people
  WHERE id = p_secondary_person_id AND org_id = p_org_id;

  UPDATE public.people
  SET first_name = v_surviving_first,
      last_name = v_surviving_last,
      email = v_surviving_email,
      phone = v_surviving_phone,
      preferred_language = v_surviving_lang,
      ward_precinct = v_surviving_ward,
      preferred_contact_method = v_surviving_pcm,
      source_code = v_surviving_source,
      owner_person_id = v_surviving_owner,
      referral_code = v_surviving_ref_code,
      bad_email = v_surviving_bad_email,
      bad_phone = v_surviving_bad_phone,
      do_not_contact = v_surviving_dnc,
      do_not_contact_at = v_surviving_dnc_at,
      do_not_call = v_surviving_dnc_call,
      do_not_call_at = v_surviving_dnc_call_at,
      reminders_opt_out = v_surviving_rem_opt_out,
      broadcast_opt_out = v_surviving_bcast_opt_out,
      broadcast_opt_out_at = v_surviving_bcast_opt_out_at,
      next_follow_up_at = v_surviving_follow_up_at,
      next_follow_up_note = v_surviving_follow_up_note,
      skills = v_merged_skills,
      availability = v_merged_availability,
      interests = v_merged_interests,
      notes = v_merged_notes
  WHERE id = p_primary_person_id AND org_id = p_org_id;

  -- Promote waitlists on any shift where deduplicating active RSVPs freed a seat.
  IF cardinality(v_freed_shift_ids) > 0 THEN
    FOR v_shift_id IN SELECT unnest(v_freed_shift_ids) AS id ORDER BY id ASC
    LOOP
      PERFORM private.promote_waitlist_for_shift(
        p_org_id,
        v_shift_id,
        p_preallocated_manage_tokens
      );
    END LOOP;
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
    'person.merged',
    'person',
    p_primary_person_id,
    jsonb_build_object(
      'secondary_person_id', p_secondary_person_id,
      'moved_counts', jsonb_build_object(
        'rsvps', v_moved_rsvps,
        'cancelled_duplicate_rsvps', v_cancelled_rsvps,
        'waitlist_entries', v_moved_waitlist,
        'revoked_host_tokens', v_revoked_hosts,
        'activities', v_moved_activities,
        'call_results', v_moved_calls,
        'broadcast_sends', v_moved_broadcasts,
        'email_outbox', v_moved_outbox,
        'followup_sends', v_moved_followups,
        'tags', v_moved_tags,
        'external_ids', v_moved_ext
      ),
      'discarded_external_ids', v_discarded_ext
    )
  );

  RETURN jsonb_build_object(
    'merged', true,
    'primary_person_id', p_primary_person_id,
    'secondary_person_id', p_secondary_person_id,
    'moved_counts', jsonb_build_object(
      'rsvps', v_moved_rsvps,
      'cancelled_duplicate_rsvps', v_cancelled_rsvps,
      'waitlist_entries', v_moved_waitlist,
      'revoked_host_tokens', v_revoked_hosts,
      'activities', v_moved_activities,
      'call_results', v_moved_calls,
      'broadcast_sends', v_moved_broadcasts,
      'email_outbox', v_moved_outbox,
      'followup_sends', v_moved_followups,
      'tags', v_moved_tags,
      'external_ids', v_moved_ext
    ),
    'discarded_external_ids', v_discarded_ext
  );
END;
$$;

REVOKE ALL ON FUNCTION public.merge_supporter_people(uuid, uuid, text, uuid, uuid, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_supporter_people(uuid, uuid, text, uuid, uuid, jsonb, jsonb)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Single-pass set-based engagement ladder & starter segment filter keys
-- ---------------------------------------------------------------------------

-- 5.1 private.validate_segment_filter_spec
CREATE OR REPLACE FUNCTION private.validate_segment_filter_spec(
  p_filter_spec jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_allowed_keys text[] := ARRAY[
    'tag_ids',
    'activity_type',
    'lapsed_days',
    'source_code',
    'pipeline_stage',
    'owner_person_id',
    'ward_precinct',
    'preferred_language',
    'skill',
    'availability',
    'interest',
    'min_show_rate',
    'repeat_only',
    'contactable_channel',
    'created_within_days',
    'rsvp_status',
    'attended_min',
    'followup_due_within_days',
    'engagement_stage'
  ];
  v_key text;
  v_val jsonb;
  v_str text;
  v_num numeric;
  v_tag_item jsonb;
BEGIN
  IF p_filter_spec IS NULL OR jsonb_typeof(p_filter_spec) <> 'object' THEN
    RAISE EXCEPTION 'filter_spec must be a JSON object' USING ERRCODE = '22023';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_filter_spec)
  LOOP
    IF NOT (v_key = ANY(v_allowed_keys)) THEN
      RAISE EXCEPTION 'Unknown filter_spec key: %', v_key USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF p_filter_spec ? 'tag_ids' AND jsonb_typeof(p_filter_spec -> 'tag_ids') <> 'null' THEN
    v_val := p_filter_spec -> 'tag_ids';
    IF jsonb_typeof(v_val) <> 'array' THEN
      RAISE EXCEPTION 'tag_ids must be an array of UUIDs' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_val) > 10 THEN
      RAISE EXCEPTION 'tag_ids supports at most 10 tags' USING ERRCODE = '22023';
    END IF;
    FOR v_tag_item IN SELECT jsonb_array_elements(v_val)
    LOOP
      IF jsonb_typeof(v_tag_item) <> 'string' THEN
        RAISE EXCEPTION 'Each tag_id must be a UUID string' USING ERRCODE = '22023';
      END IF;
      PERFORM (v_tag_item #>> '{}')::uuid;
    END LOOP;
  END IF;

  IF p_filter_spec ? 'activity_type' AND jsonb_typeof(p_filter_spec -> 'activity_type') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'activity_type') <> 'string' THEN
      RAISE EXCEPTION 'activity_type must be a string' USING ERRCODE = '22023';
    END IF;
    v_str := lower(btrim(p_filter_spec ->> 'activity_type'));
    IF v_str = 'portal_activated' THEN
      v_str := 'portal';
    END IF;
    IF v_str NOT IN (
      'all', 'volunteer', 'attended', 'yard_sign', 'house_party',
      'endorsement', 'donation_pledge', 'portal', 'lapsed'
    ) THEN
      RAISE EXCEPTION 'Invalid activity_type filter: %', v_str USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'lapsed_days' AND jsonb_typeof(p_filter_spec -> 'lapsed_days') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'lapsed_days') <> 'number' THEN
      RAISE EXCEPTION 'lapsed_days must be an integer' USING ERRCODE = '22023';
    END IF;
    v_num := (p_filter_spec ->> 'lapsed_days')::numeric;
    IF v_num <> trunc(v_num) OR v_num < 7 OR v_num > 365 THEN
      RAISE EXCEPTION 'lapsed_days must be an integer between 7 and 365' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'source_code' AND jsonb_typeof(p_filter_spec -> 'source_code') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'source_code') <> 'string'
       OR char_length(btrim(p_filter_spec ->> 'source_code')) > 64 THEN
      RAISE EXCEPTION 'source_code must be a string <= 64 chars' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'pipeline_stage' AND jsonb_typeof(p_filter_spec -> 'pipeline_stage') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'pipeline_stage') <> 'string'
       OR (p_filter_spec ->> 'pipeline_stage') NOT IN ('prospect', 'active', 'leader', 'inactive') THEN
      RAISE EXCEPTION 'Invalid pipeline_stage filter' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'owner_person_id' AND jsonb_typeof(p_filter_spec -> 'owner_person_id') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'owner_person_id') <> 'string' THEN
      RAISE EXCEPTION 'owner_person_id must be a UUID string' USING ERRCODE = '22023';
    END IF;
    PERFORM (p_filter_spec ->> 'owner_person_id')::uuid;
  END IF;

  IF p_filter_spec ? 'ward_precinct' AND jsonb_typeof(p_filter_spec -> 'ward_precinct') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'ward_precinct') <> 'string'
       OR char_length(btrim(p_filter_spec ->> 'ward_precinct')) > 64 THEN
      RAISE EXCEPTION 'ward_precinct must be a string <= 64 chars' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'preferred_language' AND jsonb_typeof(p_filter_spec -> 'preferred_language') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'preferred_language') <> 'string'
       OR char_length(btrim(p_filter_spec ->> 'preferred_language')) > 32 THEN
      RAISE EXCEPTION 'preferred_language must be a string <= 32 chars' USING ERRCODE = '22023';
    END IF;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['skill', 'availability', 'interest']
  LOOP
    IF p_filter_spec ? v_key AND jsonb_typeof(p_filter_spec -> v_key) <> 'null' THEN
      IF jsonb_typeof(p_filter_spec -> v_key) <> 'string'
         OR char_length(btrim(p_filter_spec ->> v_key)) NOT BETWEEN 1 AND 40 THEN
        RAISE EXCEPTION '% must be a string between 1 and 40 chars', v_key USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  IF p_filter_spec ? 'min_show_rate' AND jsonb_typeof(p_filter_spec -> 'min_show_rate') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'min_show_rate') <> 'number' THEN
      RAISE EXCEPTION 'min_show_rate must be a number between 0 and 1' USING ERRCODE = '22023';
    END IF;
    v_num := (p_filter_spec ->> 'min_show_rate')::numeric;
    IF v_num < 0 OR v_num > 1 THEN
      RAISE EXCEPTION 'min_show_rate must be between 0 and 1' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'repeat_only' AND jsonb_typeof(p_filter_spec -> 'repeat_only') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'repeat_only') <> 'boolean' THEN
      RAISE EXCEPTION 'repeat_only must be a boolean' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'contactable_channel' AND jsonb_typeof(p_filter_spec -> 'contactable_channel') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'contactable_channel') <> 'string'
       OR (p_filter_spec ->> 'contactable_channel') NOT IN ('any', 'email', 'phone') THEN
      RAISE EXCEPTION 'contactable_channel must be any, email, or phone' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'created_within_days' AND jsonb_typeof(p_filter_spec -> 'created_within_days') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'created_within_days') <> 'number' THEN
      RAISE EXCEPTION 'created_within_days must be an integer' USING ERRCODE = '22023';
    END IF;
    v_num := (p_filter_spec ->> 'created_within_days')::numeric;
    IF v_num <> trunc(v_num) OR v_num < 1 OR v_num > 365 THEN
      RAISE EXCEPTION 'created_within_days must be an integer between 1 and 365' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'rsvp_status' AND jsonb_typeof(p_filter_spec -> 'rsvp_status') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'rsvp_status') <> 'string'
       OR (p_filter_spec ->> 'rsvp_status') NOT IN ('confirmed', 'attended', 'no_show', 'cancelled') THEN
      RAISE EXCEPTION 'Invalid rsvp_status filter' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'attended_min' AND jsonb_typeof(p_filter_spec -> 'attended_min') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'attended_min') <> 'number' THEN
      RAISE EXCEPTION 'attended_min must be an integer' USING ERRCODE = '22023';
    END IF;
    v_num := (p_filter_spec ->> 'attended_min')::numeric;
    IF v_num <> trunc(v_num) OR v_num < 1 OR v_num > 1000 THEN
      RAISE EXCEPTION 'attended_min must be an integer between 1 and 1000' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'followup_due_within_days' AND jsonb_typeof(p_filter_spec -> 'followup_due_within_days') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'followup_due_within_days') <> 'number' THEN
      RAISE EXCEPTION 'followup_due_within_days must be an integer' USING ERRCODE = '22023';
    END IF;
    v_num := (p_filter_spec ->> 'followup_due_within_days')::numeric;
    IF v_num <> trunc(v_num) OR v_num < 0 OR v_num > 365 THEN
      RAISE EXCEPTION 'followup_due_within_days must be an integer between 0 and 365' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_filter_spec ? 'engagement_stage' AND jsonb_typeof(p_filter_spec -> 'engagement_stage') <> 'null' THEN
    IF jsonb_typeof(p_filter_spec -> 'engagement_stage') <> 'string'
       OR (p_filter_spec ->> 'engagement_stage') NOT IN ('new', 'signed_up', 'active', 'core_leader', 'lapsed') THEN
      RAISE EXCEPTION 'Invalid engagement_stage filter' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN coalesce(lower(btrim(p_filter_spec ->> 'activity_type')), '') = 'donation_pledge';
EXCEPTION
  WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'Invalid UUID value in filter_spec' USING ERRCODE = '22023';
END;
$$;

REVOKE ALL ON FUNCTION private.validate_segment_filter_spec(jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_segment_filter_spec(jsonb)
  TO service_role;

-- 5.2 private.segment_matching_people (single-pass engagement ladder CTE + starter keys)
CREATE OR REPLACE FUNCTION private.segment_matching_people(
  p_org_id uuid,
  p_filter_spec jsonb,
  p_can_financial boolean,
  p_include_dnc boolean DEFAULT false
)
RETURNS TABLE (person_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_today date;
  v_requires_financial boolean;
  v_tag_ids uuid[] := '{}'::uuid[];
  v_tag_count integer := 0;
  v_valid_tag_count integer := 0;
  v_activity_type text;
  v_lapsed_days integer := 30;
  v_source_code text;
  v_pipeline_stage text;
  v_owner_person_id uuid;
  v_ward_precinct text;
  v_preferred_language text;
  v_skill text;
  v_availability text;
  v_interest text;
  v_min_show_rate numeric;
  v_repeat_only boolean := false;
  v_contactable_channel text := 'any';
  v_created_within_days integer;
  v_rsvp_status text;
  v_attended_min integer;
  v_followup_due_within_days integer;
  v_engagement_stage text;
BEGIN
  v_requires_financial := private.validate_segment_filter_spec(coalesce(p_filter_spec, '{}'::jsonb));

  IF v_requires_financial AND NOT coalesce(p_can_financial, false) THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for donation_pledge filter'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_tz IS NULL THEN
    RETURN;
  END IF;

  v_today := (now() AT TIME ZONE v_org_tz)::date;

  IF p_filter_spec ? 'tag_ids' AND jsonb_typeof(p_filter_spec -> 'tag_ids') = 'array' THEN
    SELECT coalesce(array_agg(DISTINCT (x #>> '{}')::uuid), '{}'::uuid[])
    INTO v_tag_ids
    FROM jsonb_array_elements(p_filter_spec -> 'tag_ids') AS x;

    v_tag_count := coalesce(cardinality(v_tag_ids), 0);
    IF v_tag_count > 0 THEN
      SELECT count(*)::int INTO v_valid_tag_count
      FROM public.supporter_tags st
      WHERE st.org_id = p_org_id
        AND st.id = ANY(v_tag_ids);

      IF v_valid_tag_count <> v_tag_count THEN
        RETURN;
      END IF;
    END IF;
  END IF;

  v_activity_type := lower(btrim(coalesce(p_filter_spec ->> 'activity_type', '')));
  IF v_activity_type = 'portal_activated' THEN
    v_activity_type := 'portal';
  END IF;

  IF p_filter_spec ? 'lapsed_days' AND jsonb_typeof(p_filter_spec -> 'lapsed_days') = 'number' THEN
    v_lapsed_days := GREATEST(7, LEAST(365, (p_filter_spec ->> 'lapsed_days')::int));
  END IF;

  v_source_code := nullif(btrim(coalesce(p_filter_spec ->> 'source_code', '')), '');
  v_pipeline_stage := nullif(btrim(coalesce(p_filter_spec ->> 'pipeline_stage', '')), '');

  IF p_filter_spec ? 'owner_person_id' AND jsonb_typeof(p_filter_spec -> 'owner_person_id') = 'string' THEN
    v_owner_person_id := (p_filter_spec ->> 'owner_person_id')::uuid;
    IF NOT EXISTS (
      SELECT 1 FROM public.people op
      WHERE op.id = v_owner_person_id AND op.org_id = p_org_id
    ) THEN
      RETURN;
    END IF;
  END IF;

  v_ward_precinct := nullif(btrim(coalesce(p_filter_spec ->> 'ward_precinct', '')), '');
  v_preferred_language := nullif(btrim(coalesce(p_filter_spec ->> 'preferred_language', '')), '');
  v_skill := nullif(lower(btrim(coalesce(p_filter_spec ->> 'skill', ''))), '');
  v_availability := nullif(lower(btrim(coalesce(p_filter_spec ->> 'availability', ''))), '');
  v_interest := nullif(lower(btrim(coalesce(p_filter_spec ->> 'interest', ''))), '');

  IF p_filter_spec ? 'min_show_rate' AND jsonb_typeof(p_filter_spec -> 'min_show_rate') = 'number' THEN
    v_min_show_rate := (p_filter_spec ->> 'min_show_rate')::numeric;
  END IF;

  IF p_filter_spec ? 'repeat_only' AND jsonb_typeof(p_filter_spec -> 'repeat_only') = 'boolean' THEN
    v_repeat_only := (p_filter_spec ->> 'repeat_only')::boolean;
  END IF;

  IF p_filter_spec ? 'contactable_channel' AND jsonb_typeof(p_filter_spec -> 'contactable_channel') = 'string' THEN
    v_contactable_channel := p_filter_spec ->> 'contactable_channel';
  END IF;

  IF p_filter_spec ? 'created_within_days' AND jsonb_typeof(p_filter_spec -> 'created_within_days') = 'number' THEN
    v_created_within_days := (p_filter_spec ->> 'created_within_days')::int;
  END IF;

  v_rsvp_status := nullif(btrim(coalesce(p_filter_spec ->> 'rsvp_status', '')), '');

  IF p_filter_spec ? 'attended_min' AND jsonb_typeof(p_filter_spec -> 'attended_min') = 'number' THEN
    v_attended_min := (p_filter_spec ->> 'attended_min')::int;
  END IF;

  IF p_filter_spec ? 'followup_due_within_days' AND jsonb_typeof(p_filter_spec -> 'followup_due_within_days') = 'number' THEN
    v_followup_due_within_days := (p_filter_spec ->> 'followup_due_within_days')::int;
  END IF;

  v_engagement_stage := nullif(btrim(coalesce(p_filter_spec ->> 'engagement_stage', '')), '');

  RETURN QUERY
  WITH rsvp_agg AS (
    SELECT
      r.person_id,
      bool_or(r.status IN ('confirmed', 'attended')) AS is_volunteer,
      count(*) FILTER (WHERE r.status <> 'cancelled')::int AS rsvp_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'attended')::int AS attended_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'no_show')::int AS no_show_count,
      bool_or(r.status = 'confirmed') AS has_rsvp_confirmed,
      bool_or(r.status = 'attended') AS has_rsvp_attended,
      bool_or(r.status = 'no_show') AS has_rsvp_no_show,
      bool_or(r.status = 'cancelled') AS has_rsvp_cancelled,
      bool_or(
        r.status = 'confirmed'
        AND s.status = 'active'
        AND (s.starts_at AT TIME ZONE v_org_tz)::date >= v_today
      ) AS has_upcoming_confirmed_rsvp,
      max((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (
        WHERE r.status = 'attended'
           OR (
             r.status = 'confirmed'
             AND (s.starts_at AT TIME ZONE v_org_tz)::date <= v_today
           )
      ) AS max_rsvp_engaged_on,
      max(s.ends_at) FILTER (WHERE r.status = 'attended') AS max_attended_shift_ends_at,
      max(r.created_at) FILTER (WHERE r.status <> 'cancelled') AS max_non_cancelled_rsvp_created_at
    FROM public.rsvps r
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    WHERE r.org_id = p_org_id
    GROUP BY r.person_id
  ),
  activity_agg AS (
    SELECT
      a.person_id,
      bool_or(a.activity_type = 'yard_sign' AND a.status IN ('planned', 'completed')) AS is_yard_sign_host,
      bool_or(a.activity_type = 'house_party' AND a.status IN ('planned', 'completed')) AS is_house_party_host,
      bool_or(a.activity_type = 'endorsement' AND a.status = 'completed') AS is_endorsement,
      bool_or(a.activity_type = 'donation_pledge' AND a.status IN ('planned', 'completed')) AS is_pledged_donor,
      max(a.occurred_on) FILTER (
        WHERE a.status = 'completed'
          AND a.activity_type <> 'donation_pledge'
          AND a.occurred_on <= v_today
      ) AS max_activity_engaged_on,
      max((a.occurred_on::timestamp) AT TIME ZONE v_org_tz) FILTER (
        WHERE a.activity_type <> 'donation_pledge'
          AND a.status <> 'cancelled'
      ) AS max_activity_occurred_at
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
  ),
  call_agg AS (
    SELECT
      cr.person_id,
      max(cr.created_at) AS max_call_result_created_at
    FROM public.call_results cr
    WHERE cr.org_id = p_org_id
    GROUP BY cr.person_id
  ),
  ref_agg AS (
    SELECT
      referrer_id AS person_id,
      count(DISTINCT referred_id)::int AS recruited_count
    FROM (
      SELECT p2.referrer_person_id AS referrer_id, p2.id AS referred_id
      FROM public.people p2
      WHERE p2.org_id = p_org_id
        AND p2.referrer_person_id IS NOT NULL
        AND p2.referrer_person_id <> p2.id
      UNION
      SELECT r2.referrer_person_id AS referrer_id, r2.person_id AS referred_id
      FROM public.rsvps r2
      WHERE r2.org_id = p_org_id
        AND r2.referrer_person_id IS NOT NULL
        AND r2.referrer_person_id <> r2.person_id
    ) refs
    GROUP BY referrer_id
  ),
  account_agg AS (
    SELECT pa.person_id
    FROM public.person_accounts pa
    WHERE pa.org_id = p_org_id
    GROUP BY pa.person_id
  ),
  tag_agg AS (
    SELECT
      pt.person_id,
      count(DISTINCT pt.tag_id)::int AS matched_tags
    FROM public.person_tags pt
    WHERE pt.org_id = p_org_id
      AND v_tag_count > 0
      AND pt.tag_id = ANY(v_tag_ids)
    GROUP BY pt.person_id
  ),
  enriched AS (
    SELECT
      p.id AS person_id,
      p.source_code,
      p.pipeline_stage,
      p.owner_person_id,
      p.ward_precinct,
      p.preferred_language,
      p.skills,
      p.availability,
      p.interests,
      p.do_not_contact,
      p.do_not_call,
      p.bad_email,
      p.bad_phone,
      p.reminders_opt_out,
      p.phone,
      p.created_at,
      p.next_follow_up_at,
      (es.email IS NOT NULL) AS is_email_suppressed,
      coalesce(ra.is_volunteer, false) AS is_volunteer,
      coalesce(ra.rsvp_count, 0) AS rsvp_count,
      coalesce(ra.attended_count, 0) AS attended_count,
      coalesce(ra.no_show_count, 0) AS no_show_count,
      coalesce(ra.has_rsvp_confirmed, false) AS has_rsvp_confirmed,
      coalesce(ra.has_rsvp_attended, false) AS has_rsvp_attended,
      coalesce(ra.has_rsvp_no_show, false) AS has_rsvp_no_show,
      coalesce(ra.has_rsvp_cancelled, false) AS has_rsvp_cancelled,
      coalesce(ra.has_upcoming_confirmed_rsvp, false) AS has_upcoming_confirmed_rsvp,
      coalesce(aa.is_yard_sign_host, false) AS is_yard_sign_host,
      coalesce(aa.is_house_party_host, false) AS is_house_party_host,
      coalesce(aa.is_endorsement, false) AS is_endorsement,
      coalesce(aa.is_pledged_donor, false) AS is_pledged_donor,
      (acc.person_id IS NOT NULL) AS has_portal,
      coalesce(ta.matched_tags, 0) AS matched_tags,
      coalesce(rfa.recruited_count, 0) AS recruited_count,
      GREATEST(
        (p.created_at AT TIME ZONE v_org_tz)::date,
        coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
        coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
      ) AS last_engaged_on,
      GREATEST(
        coalesce(ra.max_attended_shift_ends_at, '-infinity'::timestamptz),
        coalesce(ra.max_non_cancelled_rsvp_created_at, '-infinity'::timestamptz),
        coalesce(ca.max_call_result_created_at, '-infinity'::timestamptz),
        coalesce(aa.max_activity_occurred_at, '-infinity'::timestamptz)
      ) AS last_engagement_at
    FROM public.people p
    LEFT JOIN public.email_suppressions es ON es.email = p.email
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN call_agg ca ON ca.person_id = p.id
    LEFT JOIN ref_agg rfa ON rfa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    LEFT JOIN tag_agg ta ON ta.person_id = p.id
    WHERE p.org_id = p_org_id
  ),
  staged AS (
    SELECT
      e.*,
      CASE
        WHEN (e.attended_count >= 3 OR (e.attended_count >= 1 AND e.recruited_count >= 2))
             AND e.last_engagement_at >= now() - interval '45 days'
          THEN 'core_leader'
        WHEN e.attended_count >= 2
             AND e.last_engagement_at < now() - interval '21 days'
             AND NOT e.has_upcoming_confirmed_rsvp
          THEN 'lapsed'
        WHEN e.attended_count >= 1
          THEN 'active'
        WHEN e.rsvp_count >= 1
          THEN 'signed_up'
        ELSE 'new'
      END AS engagement_stage
    FROM enriched e
  )
  SELECT st.person_id
  FROM staged st
  WHERE (coalesce(p_include_dnc, false) OR st.do_not_contact = false)
    AND (v_tag_count = 0 OR st.matched_tags = v_tag_count)
    AND (v_source_code IS NULL OR st.source_code = v_source_code)
    AND (v_pipeline_stage IS NULL OR st.pipeline_stage = v_pipeline_stage)
    AND (v_owner_person_id IS NULL OR st.owner_person_id = v_owner_person_id)
    AND (v_ward_precinct IS NULL OR st.ward_precinct = v_ward_precinct)
    AND (v_preferred_language IS NULL OR st.preferred_language = v_preferred_language)
    AND (v_skill IS NULL OR v_skill = ANY(st.skills))
    AND (v_availability IS NULL OR v_availability = ANY(st.availability))
    AND (v_interest IS NULL OR v_interest = ANY(st.interests))
    AND (NOT v_repeat_only OR st.attended_count >= 2)
    AND (v_created_within_days IS NULL OR st.created_at >= now() - make_interval(days => v_created_within_days))
    AND (v_attended_min IS NULL OR st.attended_count >= v_attended_min)
    AND (
      v_followup_due_within_days IS NULL
      OR (
        st.next_follow_up_at IS NOT NULL
        AND st.next_follow_up_at <= now() + make_interval(days => v_followup_due_within_days)
      )
    )
    AND (
      v_rsvp_status IS NULL
      OR (v_rsvp_status = 'confirmed' AND st.has_rsvp_confirmed)
      OR (v_rsvp_status = 'attended' AND st.has_rsvp_attended)
      OR (v_rsvp_status = 'no_show' AND st.has_rsvp_no_show)
      OR (v_rsvp_status = 'cancelled' AND st.has_rsvp_cancelled)
    )
    AND (v_engagement_stage IS NULL OR st.engagement_stage = v_engagement_stage)
    AND (
      v_min_show_rate IS NULL
      OR (
        (st.attended_count + st.no_show_count) >= 3
        AND round(
          st.attended_count::numeric / (st.attended_count + st.no_show_count),
          4
        ) >= v_min_show_rate
      )
    )
    AND (
      v_contactable_channel = 'any'
      OR coalesce(p_include_dnc, false)
      OR (
        v_contactable_channel = 'email'
        AND st.do_not_contact = false
        AND st.bad_email = false
        AND st.reminders_opt_out = false
        AND st.is_email_suppressed = false
      )
      OR (
        v_contactable_channel = 'phone'
        AND st.do_not_contact = false
        AND st.do_not_call = false
        AND st.bad_phone = false
        AND st.phone IS NOT NULL
        AND btrim(st.phone) <> ''
      )
    )
    AND (
      v_activity_type IN ('', 'all')
      OR (v_activity_type = 'volunteer' AND st.is_volunteer)
      OR (v_activity_type = 'attended' AND st.attended_count >= 1)
      OR (v_activity_type = 'yard_sign' AND st.is_yard_sign_host)
      OR (v_activity_type = 'house_party' AND st.is_house_party_host)
      OR (v_activity_type = 'endorsement' AND st.is_endorsement)
      OR (v_activity_type = 'donation_pledge' AND st.is_pledged_donor)
      OR (v_activity_type = 'portal' AND st.has_portal)
      OR (
        v_activity_type = 'lapsed'
        AND (coalesce(p_include_dnc, false) OR st.do_not_contact = false)
        AND NOT st.has_upcoming_confirmed_rsvp
        AND st.last_engaged_on < (v_today - v_lapsed_days)
      )
    );
END;
$$;

REVOKE ALL ON FUNCTION private.segment_matching_people(uuid, jsonb, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.segment_matching_people(uuid, jsonb, boolean, boolean)
  TO service_role;

-- 5.3 public.list_saved_segments_with_counts (same signature; single-pass CTE with engagement ladder)
CREATE OR REPLACE FUNCTION public.list_saved_segments_with_counts(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  name text,
  description text,
  filter_spec jsonb,
  requires_financial_access boolean,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  match_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_today date;
  v_role text;
  v_is_platform_admin boolean := false;
  v_can_financial boolean;
BEGIN
  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_tz IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_actor_user_id
  ) INTO v_is_platform_admin;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    (v_is_platform_admin AND coalesce(p_actor_aal, '') = 'aal2')
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2')
    OR v_role = 'organizer',
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to view saved segments' USING ERRCODE = '42501';
  END IF;

  v_today := (now() AT TIME ZONE v_org_tz)::date;
  v_can_financial := private.actor_can_access_org_financials(
    p_org_id,
    p_actor_user_id,
    p_actor_aal
  );

  RETURN QUERY
  WITH visible_segments AS MATERIALIZED (
    SELECT
      ss.id,
      ss.org_id,
      ss.name,
      ss.description,
      ss.filter_spec,
      ss.requires_financial_access,
      ss.created_by,
      ss.created_at,
      ss.updated_at,
      CASE
        WHEN ss.filter_spec ? 'tag_ids' AND jsonb_typeof(ss.filter_spec -> 'tag_ids') = 'array' THEN
          coalesce(
            (
              SELECT array_agg(DISTINCT (x #>> '{}')::uuid)
              FROM jsonb_array_elements(ss.filter_spec -> 'tag_ids') AS x
            ),
            '{}'::uuid[]
          )
        ELSE '{}'::uuid[]
      END AS f_tag_ids,
      CASE
        WHEN lower(btrim(coalesce(ss.filter_spec ->> 'activity_type', ''))) = 'portal_activated' THEN 'portal'
        ELSE lower(btrim(coalesce(ss.filter_spec ->> 'activity_type', '')))
      END AS f_activity_type,
      CASE
        WHEN ss.filter_spec ? 'lapsed_days' AND jsonb_typeof(ss.filter_spec -> 'lapsed_days') = 'number'
          THEN GREATEST(7, LEAST(365, (ss.filter_spec ->> 'lapsed_days')::int))
        ELSE 30
      END AS f_lapsed_days,
      nullif(btrim(coalesce(ss.filter_spec ->> 'source_code', '')), '') AS f_source_code,
      nullif(btrim(coalesce(ss.filter_spec ->> 'pipeline_stage', '')), '') AS f_pipeline_stage,
      CASE
        WHEN ss.filter_spec ? 'owner_person_id' AND jsonb_typeof(ss.filter_spec -> 'owner_person_id') = 'string'
          THEN (ss.filter_spec ->> 'owner_person_id')::uuid
        ELSE NULL::uuid
      END AS f_owner_person_id,
      nullif(btrim(coalesce(ss.filter_spec ->> 'ward_precinct', '')), '') AS f_ward_precinct,
      nullif(btrim(coalesce(ss.filter_spec ->> 'preferred_language', '')), '') AS f_preferred_language,
      nullif(lower(btrim(coalesce(ss.filter_spec ->> 'skill', ''))), '') AS f_skill,
      nullif(lower(btrim(coalesce(ss.filter_spec ->> 'availability', ''))), '') AS f_availability,
      nullif(lower(btrim(coalesce(ss.filter_spec ->> 'interest', ''))), '') AS f_interest,
      CASE
        WHEN ss.filter_spec ? 'min_show_rate' AND jsonb_typeof(ss.filter_spec -> 'min_show_rate') = 'number'
          THEN (ss.filter_spec ->> 'min_show_rate')::numeric
        ELSE NULL::numeric
      END AS f_min_show_rate,
      CASE
        WHEN ss.filter_spec ? 'repeat_only' AND jsonb_typeof(ss.filter_spec -> 'repeat_only') = 'boolean'
          THEN (ss.filter_spec ->> 'repeat_only')::boolean
        ELSE false
      END AS f_repeat_only,
      CASE
        WHEN ss.filter_spec ? 'contactable_channel' AND jsonb_typeof(ss.filter_spec -> 'contactable_channel') = 'string'
          THEN ss.filter_spec ->> 'contactable_channel'
        ELSE 'any'
      END AS f_contactable_channel,
      CASE
        WHEN ss.filter_spec ? 'created_within_days' AND jsonb_typeof(ss.filter_spec -> 'created_within_days') = 'number'
          THEN (ss.filter_spec ->> 'created_within_days')::int
        ELSE NULL::int
      END AS f_created_within_days,
      nullif(btrim(coalesce(ss.filter_spec ->> 'rsvp_status', '')), '') AS f_rsvp_status,
      CASE
        WHEN ss.filter_spec ? 'attended_min' AND jsonb_typeof(ss.filter_spec -> 'attended_min') = 'number'
          THEN (ss.filter_spec ->> 'attended_min')::int
        ELSE NULL::int
      END AS f_attended_min,
      CASE
        WHEN ss.filter_spec ? 'followup_due_within_days' AND jsonb_typeof(ss.filter_spec -> 'followup_due_within_days') = 'number'
          THEN (ss.filter_spec ->> 'followup_due_within_days')::int
        ELSE NULL::int
      END AS f_followup_due_within_days,
      nullif(btrim(coalesce(ss.filter_spec ->> 'engagement_stage', '')), '') AS f_engagement_stage
    FROM public.saved_segments ss
    WHERE ss.org_id = p_org_id
      AND (
        v_can_financial
        OR (
          ss.requires_financial_access = false
          AND coalesce(ss.filter_spec ->> 'activity_type', '') <> 'donation_pledge'
        )
      )
  ),
  org_valid_tags AS MATERIALIZED (
    SELECT coalesce(array_agg(st.id), '{}'::uuid[]) AS tag_ids
    FROM public.supporter_tags st
    WHERE st.org_id = p_org_id
  ),
  rsvp_agg AS (
    SELECT
      r.person_id,
      bool_or(r.status IN ('confirmed', 'attended')) AS is_volunteer,
      count(*) FILTER (WHERE r.status <> 'cancelled')::int AS rsvp_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'attended')::int AS attended_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'no_show')::int AS no_show_count,
      bool_or(r.status = 'confirmed') AS has_rsvp_confirmed,
      bool_or(r.status = 'attended') AS has_rsvp_attended,
      bool_or(r.status = 'no_show') AS has_rsvp_no_show,
      bool_or(r.status = 'cancelled') AS has_rsvp_cancelled,
      bool_or(
        r.status = 'confirmed'
        AND s.status = 'active'
        AND (s.starts_at AT TIME ZONE v_org_tz)::date >= v_today
      ) AS has_upcoming_confirmed_rsvp,
      max((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (
        WHERE r.status = 'attended'
           OR (
             r.status = 'confirmed'
             AND (s.starts_at AT TIME ZONE v_org_tz)::date <= v_today
           )
      ) AS max_rsvp_engaged_on,
      max(s.ends_at) FILTER (WHERE r.status = 'attended') AS max_attended_shift_ends_at,
      max(r.created_at) FILTER (WHERE r.status <> 'cancelled') AS max_non_cancelled_rsvp_created_at
    FROM public.rsvps r
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    WHERE r.org_id = p_org_id
    GROUP BY r.person_id
  ),
  activity_agg AS (
    SELECT
      a.person_id,
      bool_or(a.activity_type = 'yard_sign' AND a.status IN ('planned', 'completed')) AS is_yard_sign_host,
      bool_or(a.activity_type = 'house_party' AND a.status IN ('planned', 'completed')) AS is_house_party_host,
      bool_or(a.activity_type = 'endorsement' AND a.status = 'completed') AS is_endorsement,
      bool_or(a.activity_type = 'donation_pledge' AND a.status IN ('planned', 'completed')) AS is_pledged_donor,
      max(a.occurred_on) FILTER (
        WHERE a.status = 'completed'
          AND a.activity_type <> 'donation_pledge'
          AND a.occurred_on <= v_today
      ) AS max_activity_engaged_on,
      max((a.occurred_on::timestamp) AT TIME ZONE v_org_tz) FILTER (
        WHERE a.activity_type <> 'donation_pledge'
          AND a.status <> 'cancelled'
      ) AS max_activity_occurred_at
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
  ),
  call_agg AS (
    SELECT
      cr.person_id,
      max(cr.created_at) AS max_call_result_created_at
    FROM public.call_results cr
    WHERE cr.org_id = p_org_id
    GROUP BY cr.person_id
  ),
  ref_agg AS (
    SELECT
      referrer_id AS person_id,
      count(DISTINCT referred_id)::int AS recruited_count
    FROM (
      SELECT p2.referrer_person_id AS referrer_id, p2.id AS referred_id
      FROM public.people p2
      WHERE p2.org_id = p_org_id
        AND p2.referrer_person_id IS NOT NULL
        AND p2.referrer_person_id <> p2.id
      UNION
      SELECT r2.referrer_person_id AS referrer_id, r2.person_id AS referred_id
      FROM public.rsvps r2
      WHERE r2.org_id = p_org_id
        AND r2.referrer_person_id IS NOT NULL
        AND r2.referrer_person_id <> r2.person_id
    ) refs
    GROUP BY referrer_id
  ),
  account_agg AS (
    SELECT pa.person_id
    FROM public.person_accounts pa
    WHERE pa.org_id = p_org_id
    GROUP BY pa.person_id
  ),
  tag_agg AS (
    SELECT
      pt.person_id,
      array_agg(DISTINCT pt.tag_id) AS tag_ids
    FROM public.person_tags pt
    WHERE pt.org_id = p_org_id
    GROUP BY pt.person_id
  ),
  people_base AS (
    SELECT
      p.id AS person_id,
      p.source_code,
      p.pipeline_stage,
      p.owner_person_id,
      p.ward_precinct,
      p.preferred_language,
      p.skills,
      p.availability,
      p.interests,
      p.do_not_call,
      p.do_not_contact,
      p.bad_email,
      p.bad_phone,
      p.reminders_opt_out,
      p.phone,
      p.created_at,
      p.next_follow_up_at,
      (es.email IS NOT NULL) AS is_email_suppressed,
      coalesce(ra.is_volunteer, false) AS is_volunteer,
      coalesce(ra.rsvp_count, 0) AS rsvp_count,
      coalesce(ra.attended_count, 0) AS attended_count,
      coalesce(ra.no_show_count, 0) AS no_show_count,
      coalesce(ra.has_rsvp_confirmed, false) AS has_rsvp_confirmed,
      coalesce(ra.has_rsvp_attended, false) AS has_rsvp_attended,
      coalesce(ra.has_rsvp_no_show, false) AS has_rsvp_no_show,
      coalesce(ra.has_rsvp_cancelled, false) AS has_rsvp_cancelled,
      coalesce(ra.has_upcoming_confirmed_rsvp, false) AS has_upcoming_confirmed_rsvp,
      coalesce(aa.is_yard_sign_host, false) AS is_yard_sign_host,
      coalesce(aa.is_house_party_host, false) AS is_house_party_host,
      coalesce(aa.is_endorsement, false) AS is_endorsement,
      coalesce(aa.is_pledged_donor, false) AS is_pledged_donor,
      (acc.person_id IS NOT NULL) AS has_portal,
      coalesce(ta.tag_ids, '{}'::uuid[]) AS tag_ids,
      coalesce(rfa.recruited_count, 0) AS recruited_count,
      GREATEST(
        (p.created_at AT TIME ZONE v_org_tz)::date,
        coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
        coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
      ) AS last_engaged_on,
      GREATEST(
        coalesce(ra.max_attended_shift_ends_at, '-infinity'::timestamptz),
        coalesce(ra.max_non_cancelled_rsvp_created_at, '-infinity'::timestamptz),
        coalesce(ca.max_call_result_created_at, '-infinity'::timestamptz),
        coalesce(aa.max_activity_occurred_at, '-infinity'::timestamptz)
      ) AS last_engagement_at
    FROM public.people p
    LEFT JOIN public.email_suppressions es ON es.email = p.email
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN call_agg ca ON ca.person_id = p.id
    LEFT JOIN ref_agg rfa ON rfa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    LEFT JOIN tag_agg ta ON ta.person_id = p.id
    WHERE p.org_id = p_org_id
      AND p.do_not_contact = false
  ),
  people_snapshot AS MATERIALIZED (
    SELECT
      pb.*,
      CASE
        WHEN (pb.attended_count >= 3 OR (pb.attended_count >= 1 AND pb.recruited_count >= 2))
             AND pb.last_engagement_at >= now() - interval '45 days'
          THEN 'core_leader'
        WHEN pb.attended_count >= 2
             AND pb.last_engagement_at < now() - interval '21 days'
             AND NOT pb.has_upcoming_confirmed_rsvp
          THEN 'lapsed'
        WHEN pb.attended_count >= 1
          THEN 'active'
        WHEN pb.rsvp_count >= 1
          THEN 'signed_up'
        ELSE 'new'
      END AS engagement_stage
    FROM people_base pb
  )
  SELECT
    vs.id,
    vs.org_id,
    vs.name,
    vs.description,
    vs.filter_spec,
    vs.requires_financial_access,
    vs.created_by,
    vs.created_at,
    vs.updated_at,
    (
      SELECT count(*)::int
      FROM people_snapshot ps
      CROSS JOIN org_valid_tags ovt
      WHERE (cardinality(vs.f_tag_ids) = 0 OR (vs.f_tag_ids <@ ovt.tag_ids AND vs.f_tag_ids <@ ps.tag_ids))
        AND (vs.f_source_code IS NULL OR ps.source_code = vs.f_source_code)
        AND (vs.f_pipeline_stage IS NULL OR ps.pipeline_stage = vs.f_pipeline_stage)
        AND (vs.f_owner_person_id IS NULL OR ps.owner_person_id = vs.f_owner_person_id)
        AND (vs.f_ward_precinct IS NULL OR ps.ward_precinct = vs.f_ward_precinct)
        AND (vs.f_preferred_language IS NULL OR ps.preferred_language = vs.f_preferred_language)
        AND (vs.f_skill IS NULL OR vs.f_skill = ANY(ps.skills))
        AND (vs.f_availability IS NULL OR vs.f_availability = ANY(ps.availability))
        AND (vs.f_interest IS NULL OR vs.f_interest = ANY(ps.interests))
        AND (NOT vs.f_repeat_only OR ps.attended_count >= 2)
        AND (vs.f_created_within_days IS NULL OR ps.created_at >= now() - make_interval(days => vs.f_created_within_days))
        AND (vs.f_attended_min IS NULL OR ps.attended_count >= vs.f_attended_min)
        AND (
          vs.f_followup_due_within_days IS NULL
          OR (
            ps.next_follow_up_at IS NOT NULL
            AND ps.next_follow_up_at <= now() + make_interval(days => vs.f_followup_due_within_days)
          )
        )
        AND (
          vs.f_rsvp_status IS NULL
          OR (vs.f_rsvp_status = 'confirmed' AND ps.has_rsvp_confirmed)
          OR (vs.f_rsvp_status = 'attended' AND ps.has_rsvp_attended)
          OR (vs.f_rsvp_status = 'no_show' AND ps.has_rsvp_no_show)
          OR (vs.f_rsvp_status = 'cancelled' AND ps.has_rsvp_cancelled)
        )
        AND (vs.f_engagement_stage IS NULL OR ps.engagement_stage = vs.f_engagement_stage)
        AND (
          vs.f_min_show_rate IS NULL
          OR (
            (ps.attended_count + ps.no_show_count) >= 3
            AND round(
              ps.attended_count::numeric / (ps.attended_count + ps.no_show_count),
              4
            ) >= vs.f_min_show_rate
          )
        )
        AND (
          vs.f_contactable_channel = 'any'
          OR (
            vs.f_contactable_channel = 'email'
            AND ps.bad_email = false
            AND ps.reminders_opt_out = false
            AND ps.is_email_suppressed = false
          )
          OR (
            vs.f_contactable_channel = 'phone'
            AND ps.do_not_call = false
            AND ps.bad_phone = false
            AND ps.phone IS NOT NULL
            AND btrim(ps.phone) <> ''
          )
        )
        AND (
          vs.f_activity_type IN ('', 'all')
          OR (vs.f_activity_type = 'volunteer' AND ps.is_volunteer)
          OR (vs.f_activity_type = 'attended' AND ps.attended_count >= 1)
          OR (vs.f_activity_type = 'yard_sign' AND ps.is_yard_sign_host)
          OR (vs.f_activity_type = 'house_party' AND ps.is_house_party_host)
          OR (vs.f_activity_type = 'endorsement' AND ps.is_endorsement)
          OR (vs.f_activity_type = 'donation_pledge' AND ps.is_pledged_donor)
          OR (vs.f_activity_type = 'portal' AND ps.has_portal)
          OR (
            vs.f_activity_type = 'lapsed'
            AND NOT ps.has_upcoming_confirmed_rsvp
            AND ps.last_engaged_on < (v_today - vs.f_lapsed_days)
          )
        )
    ) AS match_count
  FROM visible_segments vs
  ORDER BY lower(vs.name) ASC, vs.created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_saved_segments_with_counts(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_saved_segments_with_counts(uuid, uuid, text)
  TO service_role;

-- 5.4 public.list_org_supporters (DROP prior signature since RETURNS TABLE expands)
DROP FUNCTION public.list_org_supporters(
  uuid, uuid, text, text, text, integer, integer, integer, jsonb, uuid, boolean, text
);

CREATE FUNCTION public.list_org_supporters(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_search text DEFAULT NULL,
  p_type text DEFAULT NULL,
  p_lapsed_days integer DEFAULT 30,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25,
  p_filter_spec jsonb DEFAULT NULL,
  p_segment_id uuid DEFAULT NULL,
  p_include_dnc boolean DEFAULT false,
  p_sort_by text DEFAULT 'last_engaged'
)
RETURNS TABLE (
  person_id uuid,
  first_name text,
  last_name text,
  email text,
  phone text,
  reminders_opt_out boolean,
  created_at timestamptz,
  updated_at timestamptz,
  has_portal_account boolean,
  attended_count integer,
  no_show_count integer,
  show_rate numeric,
  is_repeat_volunteer boolean,
  last_attended_on date,
  upcoming_rsvp_count integer,
  activity_count integer,
  activity_types text[],
  last_contacted_on date,
  last_engaged_on date,
  is_lapsed boolean,
  source_code text,
  ward_precinct text,
  preferred_language text,
  owner_person_id uuid,
  next_action_at date,
  pipeline_stage text,
  do_not_call boolean,
  do_not_contact boolean,
  bad_email boolean,
  bad_phone boolean,
  preferred_contact_method text,
  is_email_suppressed boolean,
  is_contactable_email boolean,
  is_contactable_phone boolean,
  tag_ids uuid[],
  engagement_stage text,
  next_follow_up_at timestamptz,
  next_follow_up_note text,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_role text;
  v_is_platform_admin boolean := false;
  v_can_financial boolean;
  v_lapsed_days integer;
  v_page integer;
  v_page_size integer;
  v_offset integer;
  v_today date;
  v_search_raw text;
  v_search_pattern text;
  v_sort_by text;
  v_seg public.saved_segments;
  v_effective_spec jsonb := '{}'::jsonb;
  v_type text;
BEGIN
  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_tz IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = p_actor_user_id
  ) INTO v_is_platform_admin;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    (v_is_platform_admin AND coalesce(p_actor_aal, '') = 'aal2')
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2')
    OR v_role = 'organizer',
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to list supporters'
      USING ERRCODE = '42501';
  END IF;

  v_can_financial := private.actor_can_access_org_financials(
    p_org_id,
    p_actor_user_id,
    p_actor_aal
  );

  v_sort_by := lower(btrim(coalesce(p_sort_by, 'last_engaged')));
  IF v_sort_by NOT IN ('last_engaged', 'show_rate', 'attended_count', 'next_action_at') THEN
    RAISE EXCEPTION 'Invalid sort_by value: %', v_sort_by USING ERRCODE = '22023';
  END IF;

  IF p_segment_id IS NOT NULL THEN
    SELECT * INTO v_seg
    FROM public.saved_segments ss
    WHERE ss.id = p_segment_id
      AND ss.org_id = p_org_id;

    IF v_seg.id IS NULL THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;
    IF (v_seg.requires_financial_access OR coalesce(v_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge')
       AND NOT v_can_financial THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for this segment'
        USING ERRCODE = '42501';
    END IF;
    v_effective_spec := coalesce(v_seg.filter_spec, '{}'::jsonb);
  END IF;

  IF p_filter_spec IS NOT NULL THEN
    PERFORM private.validate_segment_filter_spec(p_filter_spec);
    v_effective_spec := v_effective_spec || p_filter_spec;
  END IF;

  v_type := lower(btrim(coalesce(p_type, '')));
  IF v_type = 'portal_activated' THEN
    v_type := 'portal';
  END IF;
  IF v_type <> '' AND v_type <> 'all' THEN
    v_effective_spec := jsonb_set(v_effective_spec, '{activity_type}', to_jsonb(v_type));
  END IF;

  v_lapsed_days := GREATEST(7, LEAST(365, coalesce(
    NULLIF((v_effective_spec ->> 'lapsed_days')::int, 0),
    p_lapsed_days,
    30
  )));
  IF NOT (v_effective_spec ? 'lapsed_days') AND p_lapsed_days IS NOT NULL THEN
    v_effective_spec := jsonb_set(v_effective_spec, '{lapsed_days}', to_jsonb(v_lapsed_days));
  END IF;

  v_page := GREATEST(1, coalesce(p_page, 1));
  v_page_size := GREATEST(1, LEAST(100, coalesce(p_page_size, 25)));
  v_offset := (v_page - 1) * v_page_size;
  v_today := (now() AT TIME ZONE v_org_tz)::date;

  v_search_raw := btrim(coalesce(p_search, ''));
  IF v_search_raw <> '' THEN
    v_search_pattern := '%' || replace(replace(replace(v_search_raw, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT smp.person_id
    FROM private.segment_matching_people(
      p_org_id,
      v_effective_spec,
      v_can_financial,
      coalesce(p_include_dnc, false)
    ) AS smp
  ),
  rsvp_agg AS (
    SELECT
      r.person_id,
      count(*) FILTER (WHERE r.status <> 'cancelled')::int AS rsvp_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'attended')::int AS attended_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'no_show')::int AS no_show_count,
      max((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (WHERE r.status = 'attended') AS last_attended_on,
      count(*) FILTER (
        WHERE r.status = 'confirmed'
          AND s.status = 'active'
          AND (s.starts_at AT TIME ZONE v_org_tz)::date >= v_today
      )::int AS upcoming_rsvp_count,
      bool_or(
        r.status = 'confirmed'
        AND s.status = 'active'
        AND (s.starts_at AT TIME ZONE v_org_tz)::date >= v_today
      ) AS has_upcoming_confirmed_rsvp,
      max((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (
        WHERE r.status = 'attended'
           OR (
             r.status = 'confirmed'
             AND (s.starts_at AT TIME ZONE v_org_tz)::date <= v_today
           )
      ) AS max_rsvp_engaged_on,
      max(s.ends_at) FILTER (WHERE r.status = 'attended') AS max_attended_shift_ends_at,
      max(r.created_at) FILTER (WHERE r.status <> 'cancelled') AS max_non_cancelled_rsvp_created_at
    FROM public.rsvps r
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    WHERE r.org_id = p_org_id
    GROUP BY r.person_id
  ),
  activity_agg AS (
    SELECT
      a.person_id,
      count(*) FILTER (
        WHERE v_can_financial OR a.activity_type <> 'donation_pledge'
      )::int AS activity_count,
      coalesce(
        array_agg(DISTINCT a.activity_type ORDER BY a.activity_type) FILTER (
          WHERE v_can_financial OR a.activity_type <> 'donation_pledge'
        ),
        ARRAY[]::text[]
      ) AS activity_types,
      max(a.occurred_on) FILTER (
        WHERE a.activity_type = 'outreach_touch'
          AND a.status = 'completed'
          AND a.occurred_on <= v_today
      ) AS last_contacted_on,
      max(a.occurred_on) FILTER (
        WHERE a.status = 'completed'
          AND a.activity_type <> 'donation_pledge'
          AND a.occurred_on <= v_today
      ) AS max_activity_engaged_on,
      max((a.occurred_on::timestamp) AT TIME ZONE v_org_tz) FILTER (
        WHERE a.activity_type <> 'donation_pledge'
          AND a.status <> 'cancelled'
      ) AS max_activity_occurred_at
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
  ),
  call_agg AS (
    SELECT
      cr.person_id,
      max(cr.created_at) AS max_call_result_created_at
    FROM public.call_results cr
    WHERE cr.org_id = p_org_id
    GROUP BY cr.person_id
  ),
  ref_agg AS (
    SELECT
      referrer_id AS person_id,
      count(DISTINCT referred_id)::int AS recruited_count
    FROM (
      SELECT p2.referrer_person_id AS referrer_id, p2.id AS referred_id
      FROM public.people p2
      WHERE p2.org_id = p_org_id
        AND p2.referrer_person_id IS NOT NULL
        AND p2.referrer_person_id <> p2.id
      UNION
      SELECT r2.referrer_person_id AS referrer_id, r2.person_id AS referred_id
      FROM public.rsvps r2
      WHERE r2.org_id = p_org_id
        AND r2.referrer_person_id IS NOT NULL
        AND r2.referrer_person_id <> r2.person_id
    ) refs
    GROUP BY referrer_id
  ),
  account_agg AS (
    SELECT pa.person_id
    FROM public.person_accounts pa
    WHERE pa.org_id = p_org_id
    GROUP BY pa.person_id
  ),
  tag_agg AS (
    SELECT
      pt.person_id,
      coalesce(array_agg(pt.tag_id ORDER BY pt.tag_id), ARRAY[]::uuid[]) AS tag_ids
    FROM public.person_tags pt
    WHERE pt.org_id = p_org_id
    GROUP BY pt.person_id
  ),
  rows_out AS (
    SELECT
      p.id AS person_id,
      p.first_name,
      p.last_name,
      p.email,
      p.phone,
      p.reminders_opt_out,
      p.created_at,
      p.updated_at,
      (acc.person_id IS NOT NULL) AS has_portal_account,
      coalesce(ra.attended_count, 0) AS attended_count,
      coalesce(ra.no_show_count, 0) AS no_show_count,
      CASE
        WHEN (coalesce(ra.attended_count, 0) + coalesce(ra.no_show_count, 0)) > 0
          THEN round(
            coalesce(ra.attended_count, 0)::numeric
            / (coalesce(ra.attended_count, 0) + coalesce(ra.no_show_count, 0)),
            4
          )
        ELSE NULL::numeric
      END AS show_rate,
      (coalesce(ra.attended_count, 0) >= 2) AS is_repeat_volunteer,
      ra.last_attended_on,
      coalesce(ra.upcoming_rsvp_count, 0) AS upcoming_rsvp_count,
      coalesce(aa.activity_count, 0) AS activity_count,
      coalesce(aa.activity_types, ARRAY[]::text[]) AS activity_types,
      aa.last_contacted_on,
      GREATEST(
        (p.created_at AT TIME ZONE v_org_tz)::date,
        coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
        coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
      ) AS last_engaged_on,
      (
        p.do_not_contact = false
        AND (NOT coalesce(ra.has_upcoming_confirmed_rsvp, false))
        AND GREATEST(
          (p.created_at AT TIME ZONE v_org_tz)::date,
          coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
          coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
        ) < (v_today - v_lapsed_days)
      ) AS is_lapsed,
      p.source_code,
      p.ward_precinct,
      p.preferred_language,
      p.owner_person_id,
      p.next_action_at,
      p.pipeline_stage,
      p.do_not_call,
      p.do_not_contact,
      p.bad_email,
      p.bad_phone,
      p.preferred_contact_method,
      (es.email IS NOT NULL) AS is_email_suppressed,
      (
        p.do_not_contact = false
        AND p.bad_email = false
        AND p.reminders_opt_out = false
        AND es.email IS NULL
      ) AS is_contactable_email,
      (
        p.do_not_contact = false
        AND p.do_not_call = false
        AND p.bad_phone = false
        AND p.phone IS NOT NULL
        AND btrim(p.phone) <> ''
      ) AS is_contactable_phone,
      coalesce(ta.tag_ids, ARRAY[]::uuid[]) AS tag_ids,
      CASE
        WHEN (
          coalesce(ra.attended_count, 0) >= 3
          OR (coalesce(ra.attended_count, 0) >= 1 AND coalesce(rfa.recruited_count, 0) >= 2)
        )
        AND GREATEST(
          coalesce(ra.max_attended_shift_ends_at, '-infinity'::timestamptz),
          coalesce(ra.max_non_cancelled_rsvp_created_at, '-infinity'::timestamptz),
          coalesce(ca.max_call_result_created_at, '-infinity'::timestamptz),
          coalesce(aa.max_activity_occurred_at, '-infinity'::timestamptz)
        ) >= now() - interval '45 days'
          THEN 'core_leader'
        WHEN coalesce(ra.attended_count, 0) >= 2
             AND GREATEST(
               coalesce(ra.max_attended_shift_ends_at, '-infinity'::timestamptz),
               coalesce(ra.max_non_cancelled_rsvp_created_at, '-infinity'::timestamptz),
               coalesce(ca.max_call_result_created_at, '-infinity'::timestamptz),
               coalesce(aa.max_activity_occurred_at, '-infinity'::timestamptz)
             ) < now() - interval '21 days'
             AND NOT coalesce(ra.has_upcoming_confirmed_rsvp, false)
          THEN 'lapsed'
        WHEN coalesce(ra.attended_count, 0) >= 1
          THEN 'active'
        WHEN coalesce(ra.rsvp_count, 0) >= 1
          THEN 'signed_up'
        ELSE 'new'
      END AS engagement_stage,
      p.next_follow_up_at,
      CASE
        WHEN v_is_platform_admin THEN NULL::text
        ELSE p.next_follow_up_note
      END AS next_follow_up_note
    FROM matched mt
    INNER JOIN public.people p ON p.id = mt.person_id AND p.org_id = p_org_id
    LEFT JOIN public.email_suppressions es ON es.email = p.email
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN call_agg ca ON ca.person_id = p.id
    LEFT JOIN ref_agg rfa ON rfa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    LEFT JOIN tag_agg ta ON ta.person_id = p.id
    WHERE (
      v_search_pattern IS NULL
      OR p.first_name ILIKE v_search_pattern ESCAPE '\'
      OR p.last_name ILIKE v_search_pattern ESCAPE '\'
      OR (p.first_name || ' ' || p.last_name) ILIKE v_search_pattern ESCAPE '\'
      OR p.email ILIKE v_search_pattern ESCAPE '\'
      OR coalesce(p.phone, '') ILIKE v_search_pattern ESCAPE '\'
    )
  )
  SELECT
    ro.*,
    count(*) OVER () AS total_count
  FROM rows_out ro
  ORDER BY
    CASE WHEN v_sort_by = 'show_rate' AND (ro.attended_count + ro.no_show_count) >= 3 THEN 0
         WHEN v_sort_by = 'show_rate' THEN 1
         ELSE 0 END ASC,
    CASE WHEN v_sort_by = 'show_rate' AND (ro.attended_count + ro.no_show_count) >= 3 THEN ro.show_rate ELSE NULL END DESC NULLS LAST,
    CASE WHEN v_sort_by = 'attended_count' OR v_sort_by = 'show_rate' THEN ro.attended_count ELSE NULL END DESC NULLS LAST,
    CASE WHEN v_sort_by = 'next_action_at' THEN ro.next_action_at ELSE NULL END ASC NULLS LAST,
    ro.last_engaged_on DESC,
    ro.created_at DESC,
    ro.person_id ASC
  LIMIT v_page_size
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.list_org_supporters(
  uuid, uuid, text, text, text, integer, integer, integer, jsonb, uuid, boolean, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_org_supporters(
  uuid, uuid, text, text, text, integer, integer, integer, jsonb, uuid, boolean, text
) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Fifteen new SECURITY DEFINER RPCs (77 -> 92 total)
-- ---------------------------------------------------------------------------

-- 6.1 public.create_recurring_event_series
CREATE FUNCTION public.create_recurring_event_series(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_client_request_id text,
  p_event_input jsonb,
  p_recurrence_rule text,
  p_occurrence_count smallint,
  p_anchor_local_date date,
  p_local_start_time time,
  p_duration_minutes integer,
  p_timezone text,
  p_shift_template jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.event_series%ROWTYPE;
  v_series_id uuid;
  v_title text;
  v_description text;
  v_event_type text;
  v_location_type text;
  v_address_text text;
  v_address_public boolean;
  v_host_name text;
  v_visibility text;
  v_status text;
  v_join_url text;
  v_dial_in text;
  v_access_notes text;
  v_req_id text;
  v_tz text;
  v_template jsonb;
  v_i integer;
  v_occ_date date;
  v_month_start date;
  v_last_day integer;
  v_target_day integer;
  v_local_ts timestamp;
  v_starts_at timestamptz;
  v_earlier_ts timestamptz;
  v_ends_at timestamptz;
  v_event_id uuid;
  v_event_ids uuid[] := ARRAY[]::uuid[];
  v_shift_item jsonb;
  v_s_offset integer;
  v_s_dur integer;
  v_s_cap integer;
  v_s_waitlist boolean;
  v_s_starts timestamptz;
  v_s_ends timestamptz;
  v_shift_count integer := 0;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  v_req_id := nullif(btrim(coalesce(p_client_request_id, '')), '');
  IF v_req_id IS NOT NULL AND char_length(v_req_id) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'client_request_id must be between 8 and 128 characters' USING ERRCODE = '22023';
  END IF;

  -- Idempotent replay check by (org_id, client_request_id)
  IF v_req_id IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.event_series es
    WHERE es.org_id = p_org_id
      AND es.client_request_id = v_req_id;

    IF FOUND THEN
      SELECT coalesce(array_agg(e.id ORDER BY e.occurrence_index ASC), ARRAY[]::uuid[])
      INTO v_event_ids
      FROM public.events e
      WHERE e.org_id = p_org_id AND e.series_id = v_existing.id;

      RETURN jsonb_build_object(
        'series_id', v_existing.id,
        'replayed', true,
        'event_ids', to_jsonb(v_event_ids),
        'occurrence_count', v_existing.occurrence_count
      );
    END IF;
  END IF;

  IF p_recurrence_rule NOT IN ('weekly', 'biweekly', 'monthly') THEN
    RAISE EXCEPTION 'Invalid recurrence_rule' USING ERRCODE = '22023';
  END IF;
  IF p_occurrence_count IS NULL OR p_occurrence_count NOT BETWEEN 2 AND 26 THEN
    RAISE EXCEPTION 'occurrence_count must be between 2 and 26' USING ERRCODE = '22023';
  END IF;
  IF p_anchor_local_date IS NULL OR p_local_start_time IS NULL THEN
    RAISE EXCEPTION 'anchor_local_date and local_start_time are required' USING ERRCODE = '22023';
  END IF;
  IF p_duration_minutes IS NULL OR p_duration_minutes NOT BETWEEN 15 AND 720 THEN
    RAISE EXCEPTION 'duration_minutes must be between 15 and 720' USING ERRCODE = '22023';
  END IF;

  v_tz := btrim(coalesce(p_timezone, ''));
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_timezone_names t WHERE t.name = v_tz
  ) THEN
    RAISE EXCEPTION 'Invalid timezone' USING ERRCODE = '22023';
  END IF;

  v_title := btrim(coalesce(p_event_input ->> 'title', ''));
  IF char_length(v_title) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'title must be between 1 and 160 characters' USING ERRCODE = '22023';
  END IF;
  v_description := coalesce(p_event_input ->> 'description', '');
  v_event_type := coalesce(nullif(btrim(p_event_input ->> 'event_type'), ''), 'other');
  v_location_type := coalesce(nullif(btrim(p_event_input ->> 'location_type'), ''), 'in_person');
  v_address_text := nullif(btrim(coalesce(p_event_input ->> 'address_text', '')), '');
  v_address_public := coalesce((p_event_input ->> 'address_public')::boolean, false);
  v_host_name := nullif(btrim(coalesce(p_event_input ->> 'host_name', '')), '');
  v_visibility := coalesce(nullif(btrim(p_event_input ->> 'visibility'), ''), 'public');
  v_status := coalesce(nullif(btrim(p_event_input ->> 'status'), ''), 'published');
  v_join_url := nullif(btrim(coalesce(p_event_input ->> 'join_url', '')), '');
  v_dial_in := nullif(btrim(coalesce(p_event_input ->> 'dial_in', '')), '');
  v_access_notes := nullif(btrim(coalesce(p_event_input ->> 'access_notes', '')), '');

  v_template := CASE
    WHEN p_shift_template IS NOT NULL
         AND jsonb_typeof(p_shift_template) = 'array'
         AND jsonb_array_length(p_shift_template) > 0
      THEN p_shift_template
    ELSE jsonb_build_array(
      jsonb_build_object(
        'offset_minutes', 0,
        'duration_minutes', p_duration_minutes,
        'capacity', NULL,
        'waitlist_enabled', false
      )
    )
  END;

  IF jsonb_array_length(v_template) > 10 THEN
    RAISE EXCEPTION 'At most 10 shifts per series occurrence are allowed' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.event_series (
    org_id,
    created_by_user_id,
    client_request_id,
    title,
    recurrence_rule,
    monthly_rule,
    occurrence_count,
    local_start_time,
    duration_minutes,
    shift_template,
    timezone,
    status
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    v_req_id,
    v_title,
    p_recurrence_rule,
    'day_of_month_clamp',
    p_occurrence_count,
    p_local_start_time,
    p_duration_minutes,
    v_template,
    v_tz,
    'active'
  )
  RETURNING id INTO v_series_id;

  FOR v_i IN 0..(p_occurrence_count - 1) LOOP
    IF p_recurrence_rule = 'weekly' THEN
      v_occ_date := p_anchor_local_date + (v_i * 7);
    ELSIF p_recurrence_rule = 'biweekly' THEN
      v_occ_date := p_anchor_local_date + (v_i * 14);
    ELSE
      -- monthly: day_of_month_clamp computed from anchor date (Jan 31 -> Feb 28/29 -> Mar 31)
      v_month_start := (date_trunc('month', p_anchor_local_date)::date + make_interval(months => v_i))::date;
      v_last_day := EXTRACT(DAY FROM (date_trunc('month', v_month_start) + interval '1 month' - interval '1 day'))::int;
      v_target_day := LEAST(EXTRACT(DAY FROM p_anchor_local_date)::int, v_last_day);
      v_occ_date := make_date(
        EXTRACT(YEAR FROM v_month_start)::int,
        EXTRACT(MONTH FROM v_month_start)::int,
        v_target_day
      );
    END IF;

    v_local_ts := v_occ_date + p_local_start_time;
    v_starts_at := v_local_ts AT TIME ZONE v_tz;

    -- Reject nonexistent spring-forward local wall-clock times.
    IF (v_starts_at AT TIME ZONE v_tz) <> v_local_ts THEN
      RAISE EXCEPTION 'invalid_dst_time' USING ERRCODE = '22023';
    END IF;

    -- For fall-back ambiguous local times, pick the earlier UTC offset.
    v_earlier_ts := v_starts_at - interval '1 hour';
    IF (v_earlier_ts AT TIME ZONE v_tz) = v_local_ts THEN
      v_starts_at := v_earlier_ts;
    END IF;

    IF v_starts_at > clock_timestamp() + interval '6 months' THEN
      RAISE EXCEPTION 'Recurring occurrences cannot be scheduled more than 6 months ahead'
        USING ERRCODE = '22023';
    END IF;

    v_ends_at := v_starts_at + make_interval(mins => p_duration_minutes);

    INSERT INTO public.events (
      org_id,
      title,
      description,
      event_type,
      location_type,
      address_text,
      address_public,
      host_name,
      visibility,
      status,
      series_id,
      occurrence_index
    ) VALUES (
      p_org_id,
      v_title,
      v_description,
      v_event_type,
      v_location_type,
      v_address_text,
      v_address_public,
      v_host_name,
      v_visibility,
      v_status,
      v_series_id,
      (v_i + 1)::smallint
    )
    RETURNING id INTO v_event_id;

    v_event_ids := array_append(v_event_ids, v_event_id);

    IF v_join_url IS NOT NULL OR v_dial_in IS NOT NULL OR v_access_notes IS NOT NULL THEN
      INSERT INTO public.event_private_details (event_id, org_id, join_url, dial_in, access_notes)
      VALUES (v_event_id, p_org_id, v_join_url, v_dial_in, v_access_notes);
    END IF;

    FOR v_shift_item IN SELECT jsonb_array_elements(v_template)
    LOOP
      v_s_offset := coalesce((v_shift_item ->> 'offset_minutes')::int, 0);
      v_s_dur := coalesce((v_shift_item ->> 'duration_minutes')::int, p_duration_minutes);
      v_s_cap := CASE
        WHEN v_shift_item ? 'capacity' AND jsonb_typeof(v_shift_item -> 'capacity') = 'number'
          THEN (v_shift_item ->> 'capacity')::int
        ELSE NULL::int
      END;
      v_s_waitlist := coalesce((v_shift_item ->> 'waitlist_enabled')::boolean, false);

      IF v_s_dur NOT BETWEEN 15 AND 720 THEN
        RAISE EXCEPTION 'Shift duration_minutes must be between 15 and 720' USING ERRCODE = '22023';
      END IF;
      IF v_s_cap IS NOT NULL AND v_s_cap <= 0 THEN
        RAISE EXCEPTION 'Shift capacity must be positive' USING ERRCODE = '22023';
      END IF;

      v_s_starts := v_starts_at + make_interval(mins => v_s_offset);
      v_s_ends := v_s_starts + make_interval(mins => v_s_dur);

      INSERT INTO public.shifts (
        event_id, org_id, starts_at, ends_at, capacity, status, sequence, waitlist_enabled
      ) VALUES (
        v_event_id, p_org_id, v_s_starts, v_s_ends, v_s_cap, 'active', 0, v_s_waitlist
      );
      v_shift_count := v_shift_count + 1;
    END LOOP;
  END LOOP;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'event_series.created',
    'event_series',
    v_series_id,
    jsonb_build_object(
      'recurrence_rule', p_recurrence_rule,
      'occurrence_count', p_occurrence_count,
      'shift_count', v_shift_count
    )
  );

  RETURN jsonb_build_object(
    'series_id', v_series_id,
    'replayed', false,
    'event_ids', to_jsonb(v_event_ids),
    'occurrence_count', p_occurrence_count
  );
EXCEPTION
  WHEN unique_violation THEN
    IF v_req_id IS NOT NULL THEN
      SELECT * INTO v_existing
      FROM public.event_series es
      WHERE es.org_id = p_org_id
        AND es.client_request_id = v_req_id;
      IF FOUND THEN
        SELECT coalesce(array_agg(e.id ORDER BY e.occurrence_index ASC), ARRAY[]::uuid[])
        INTO v_event_ids
        FROM public.events e
        WHERE e.org_id = p_org_id AND e.series_id = v_existing.id;

        RETURN jsonb_build_object(
          'series_id', v_existing.id,
          'replayed', true,
          'event_ids', to_jsonb(v_event_ids),
          'occurrence_count', v_existing.occurrence_count
        );
      END IF;
    END IF;
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.create_recurring_event_series(
  uuid, uuid, text, text, jsonb, text, smallint, date, time, integer, text, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_recurring_event_series(
  uuid, uuid, text, text, jsonb, text, smallint, date, time, integer, text, jsonb
) TO service_role;

-- 6.2 public.update_recurring_event_series
CREATE FUNCTION public.update_recurring_event_series(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_series_id uuid,
  p_include_detached boolean DEFAULT false,
  p_title text DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_time_delta_minutes integer DEFAULT 0,
  p_new_capacity integer DEFAULT NULL,
  p_waitlist_enabled boolean DEFAULT NULL,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_series public.event_series%ROWTYPE;
  v_event_ids uuid[];
  v_shift record;
  v_taken integer;
  v_new_starts timestamptz;
  v_new_ends timestamptz;
  v_new_seq integer;
  v_updated_events integer := 0;
  v_updated_shifts integer := 0;
  v_queued_outbox integer := 0;
  v_promoted_total integer := 0;
  v_prom_cnt integer;
  v_prom_outbox uuid[];
  v_row_outbox integer;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  IF p_new_capacity IS NOT NULL AND p_new_capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be positive' USING ERRCODE = '22023';
  END IF;

  -- Global Lock Hierarchy: event_series (1) -> events (2, id ASC) -> shifts (3, id ASC)
  SELECT * INTO v_series
  FROM public.event_series es
  WHERE es.id = p_series_id AND es.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event series not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_series.status = 'cancelled' THEN
    RAISE EXCEPTION 'Event series is cancelled' USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(array_agg(e.id ORDER BY e.id ASC), ARRAY[]::uuid[])
  INTO v_event_ids
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.series_id = p_series_id
    AND e.status <> 'cancelled'
    AND (coalesce(p_include_detached, false) OR e.series_detached_at IS NULL);

  -- Lock target events in id ASC order.
  PERFORM e.id
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.id = ANY(v_event_ids)
  ORDER BY e.id ASC
  FOR UPDATE;

  -- Lock active shifts for those events in id ASC order.
  PERFORM s.id
  FROM public.shifts s
  WHERE s.org_id = p_org_id
    AND s.event_id = ANY(v_event_ids)
    AND s.status = 'active'
  ORDER BY s.id ASC
  FOR UPDATE;

  -- Only update future unstarted events (earliest shift starts_at > clock_timestamp()).
  WITH eligible_events AS (
    SELECT e.id
    FROM public.events e
    WHERE e.org_id = p_org_id
      AND e.id = ANY(v_event_ids)
      AND NOT EXISTS (
        SELECT 1 FROM public.shifts sx
        WHERE sx.org_id = p_org_id
          AND sx.event_id = e.id
          AND sx.starts_at <= clock_timestamp()
      )
  )
  SELECT coalesce(array_agg(id ORDER BY id ASC), ARRAY[]::uuid[])
  INTO v_event_ids
  FROM eligible_events;

  IF p_title IS NOT NULL OR p_description IS NOT NULL THEN
    UPDATE public.events e
    SET title = coalesce(nullif(btrim(p_title), ''), e.title),
        description = coalesce(p_description, e.description),
        updated_at = now()
    WHERE e.org_id = p_org_id
      AND e.id = ANY(v_event_ids);
    GET DIAGNOSTICS v_updated_events = ROW_COUNT;

    IF p_title IS NOT NULL AND nullif(btrim(p_title), '') IS NOT NULL THEN
      UPDATE public.event_series
      SET title = btrim(p_title)
      WHERE id = p_series_id AND org_id = p_org_id;
    END IF;
  END IF;

  -- Validate capacity and update shifts in id ASC order.
  FOR v_shift IN
    SELECT s.*
    FROM public.shifts s
    WHERE s.org_id = p_org_id
      AND s.event_id = ANY(v_event_ids)
      AND s.status = 'active'
      AND s.starts_at > clock_timestamp()
    ORDER BY s.id ASC
  LOOP
    IF p_new_capacity IS NOT NULL THEN
      SELECT count(*)::int INTO v_taken
      FROM public.rsvps r
      WHERE r.org_id = p_org_id
        AND r.shift_id = v_shift.id
        AND r.status IN ('confirmed', 'attended', 'no_show');

      IF p_new_capacity < v_taken THEN
        RAISE EXCEPTION 'capacity_below_active_rsvps' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_new_starts := v_shift.starts_at + make_interval(mins => coalesce(p_time_delta_minutes, 0));
    v_new_ends := v_shift.ends_at + make_interval(mins => coalesce(p_time_delta_minutes, 0));

    -- If disabling waitlist, close waiting entries FIRST.
    IF p_waitlist_enabled IS FALSE AND v_shift.waitlist_enabled = true THEN
      UPDATE public.shift_waitlist_entries w
      SET status = 'cancelled',
          updated_at = now()
      WHERE w.org_id = p_org_id
        AND w.shift_id = v_shift.id
        AND w.status = 'waiting';
    END IF;

    IF coalesce(p_time_delta_minutes, 0) <> 0 THEN
      UPDATE public.shifts
      SET starts_at = v_new_starts,
          ends_at = v_new_ends,
          capacity = coalesce(p_new_capacity, capacity),
          waitlist_enabled = coalesce(p_waitlist_enabled, waitlist_enabled),
          sequence = sequence + 1
      WHERE id = v_shift.id AND org_id = p_org_id
      RETURNING sequence INTO v_new_seq;

      WITH ins AS (
        INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
        SELECT
          p_org_id,
          r.person_id,
          v_shift.event_id,
          'shift_changed',
          jsonb_build_object(
            'ics_method', 'REQUEST',
            'manage_token_id', (
              SELECT emt.id
              FROM public.event_manage_tokens emt
              WHERE emt.org_id = p_org_id
                AND emt.event_id = v_shift.event_id
                AND emt.person_id = r.person_id
              ORDER BY emt.created_at DESC
              LIMIT 1
            ),
            'shift_ids', jsonb_build_array(v_shift.id),
            'rsvp_ids', jsonb_build_array(r.id),
            'shifts', jsonb_build_array(
              jsonb_build_object(
                'shift_id', v_shift.id,
                'sequence', v_new_seq,
                'starts_at', v_new_starts,
                'ends_at', v_new_ends
              )
            )
          )
        FROM public.rsvps r
        WHERE r.org_id = p_org_id
          AND r.shift_id = v_shift.id
          AND r.status = 'confirmed'
        ORDER BY r.created_at ASC, r.id ASC
        RETURNING 1
      )
      SELECT count(*)::int INTO v_row_outbox FROM ins;
      v_queued_outbox := v_queued_outbox + v_row_outbox;
    ELSE
      UPDATE public.shifts
      SET capacity = coalesce(p_new_capacity, capacity),
          waitlist_enabled = coalesce(p_waitlist_enabled, waitlist_enabled)
      WHERE id = v_shift.id AND org_id = p_org_id;
    END IF;

    v_updated_shifts := v_updated_shifts + 1;

    -- Promote waitlists when capacity increased and waitlist remains enabled.
    IF p_new_capacity IS NOT NULL
       AND (v_shift.capacity IS NULL OR p_new_capacity > v_shift.capacity)
       AND coalesce(p_waitlist_enabled, v_shift.waitlist_enabled) = true THEN
      SELECT pw.promoted_count, pw.promoted_outbox_ids
      INTO v_prom_cnt, v_prom_outbox
      FROM private.promote_waitlist_for_shift(
        p_org_id,
        v_shift.id,
        p_preallocated_manage_tokens
      ) pw;
      v_promoted_total := v_promoted_total + coalesce(v_prom_cnt, 0);
    END IF;
  END LOOP;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'event_series.updated',
    'event_series',
    p_series_id,
    jsonb_build_object(
      'include_detached', coalesce(p_include_detached, false),
      'updated_events', v_updated_events,
      'updated_shifts', v_updated_shifts,
      'queued_outbox', v_queued_outbox,
      'promoted_waitlist', v_promoted_total
    )
  );

  RETURN jsonb_build_object(
    'series_id', p_series_id,
    'updated_events', v_updated_events,
    'updated_shifts', v_updated_shifts,
    'queued_outbox_count', v_queued_outbox,
    'promoted_count', v_promoted_total
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_recurring_event_series(
  uuid, uuid, text, uuid, boolean, text, text, integer, integer, boolean, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_recurring_event_series(
  uuid, uuid, text, uuid, boolean, text, text, integer, integer, boolean, jsonb
) TO service_role;

-- 6.3 public.cancel_recurring_event_series
CREATE FUNCTION public.cancel_recurring_event_series(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_series_id uuid,
  p_include_detached boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_series public.event_series%ROWTYPE;
  v_target_event_ids uuid[];
  v_cancelled_events integer := 0;
  v_cancelled_shifts integer := 0;
  v_cancelled_rsvps integer := 0;
  v_cancelled_waitlists integer := 0;
  v_queued_outbox integer := 0;
  v_remaining_active integer := 0;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  -- Global Lock Hierarchy: event_series (1) -> events (2, id ASC) -> shifts (3, id ASC)
  SELECT * INTO v_series
  FROM public.event_series es
  WHERE es.id = p_series_id AND es.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event series not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(array_agg(e.id ORDER BY e.id ASC), ARRAY[]::uuid[])
  INTO v_target_event_ids
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.series_id = p_series_id
    AND e.status <> 'cancelled'
    AND (coalesce(p_include_detached, false) OR e.series_detached_at IS NULL);

  PERFORM e.id
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.id = ANY(v_target_event_ids)
  ORDER BY e.id ASC
  FOR UPDATE;

  PERFORM s.id
  FROM public.shifts s
  WHERE s.org_id = p_org_id
    AND s.event_id = ANY(v_target_event_ids)
    AND s.status = 'active'
  ORDER BY s.id ASC
  FOR UPDATE;

  -- Restrict to future unstarted events only.
  SELECT coalesce(array_agg(e.id ORDER BY e.id ASC), ARRAY[]::uuid[])
  INTO v_target_event_ids
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.id = ANY(v_target_event_ids)
    AND NOT EXISTS (
      SELECT 1 FROM public.shifts sx
      WHERE sx.org_id = p_org_id
        AND sx.event_id = e.id
        AND sx.starts_at <= clock_timestamp()
    );

  IF cardinality(v_target_event_ids) > 0 THEN
    -- 1. Close waiting waitlist entries FIRST (suppresses promotion).
    UPDATE public.shift_waitlist_entries w
    SET status = 'cancelled',
        updated_at = now()
    WHERE w.org_id = p_org_id
      AND w.event_id = ANY(v_target_event_ids)
      AND w.status = 'waiting';
    GET DIAGNOSTICS v_cancelled_waitlists = ROW_COUNT;

    -- 2. Cancel events.
    UPDATE public.events e
    SET status = 'cancelled',
        updated_at = now()
    WHERE e.org_id = p_org_id
      AND e.id = ANY(v_target_event_ids);
    GET DIAGNOSTICS v_cancelled_events = ROW_COUNT;

    -- 3. Cancel active shifts and bump sequence.
    UPDATE public.shifts s
    SET status = 'cancelled',
        sequence = s.sequence + 1
    WHERE s.org_id = p_org_id
      AND s.event_id = ANY(v_target_event_ids)
      AND s.status = 'active';
    GET DIAGNOSTICS v_cancelled_shifts = ROW_COUNT;

    -- 4. Queue shift_cancelled ICS CANCEL emails and cancel confirmed RSVPs.
    WITH ins AS (
      INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
      SELECT
        p_org_id,
        r.person_id,
        s.event_id,
        'shift_cancelled',
        jsonb_build_object(
          'ics_method', 'CANCEL',
          'manage_token_id', (
            SELECT emt.id
            FROM public.event_manage_tokens emt
            WHERE emt.org_id = p_org_id
              AND emt.event_id = s.event_id
              AND emt.person_id = r.person_id
            ORDER BY emt.created_at DESC
            LIMIT 1
          ),
          'shift_ids', jsonb_build_array(s.id),
          'rsvp_ids', jsonb_build_array(r.id),
          'shifts', jsonb_build_array(
            jsonb_build_object(
              'shift_id', s.id,
              'sequence', s.sequence,
              'starts_at', s.starts_at,
              'ends_at', s.ends_at
            )
          )
        )
      FROM public.rsvps r
      INNER JOIN public.shifts s
        ON s.id = r.shift_id
       AND s.event_id = r.event_id
       AND s.org_id = r.org_id
      WHERE r.org_id = p_org_id
        AND r.event_id = ANY(v_target_event_ids)
        AND r.status = 'confirmed'
      ORDER BY r.created_at ASC, r.id ASC
      RETURNING 1
    )
    SELECT count(*)::int INTO v_queued_outbox FROM ins;

    UPDATE public.rsvps r
    SET status = 'cancelled',
        updated_at = now()
    WHERE r.org_id = p_org_id
      AND r.event_id = ANY(v_target_event_ids)
      AND r.status = 'confirmed';
    GET DIAGNOSTICS v_cancelled_rsvps = ROW_COUNT;
  END IF;

  SELECT count(*)::int INTO v_remaining_active
  FROM public.events e
  WHERE e.org_id = p_org_id
    AND e.series_id = p_series_id
    AND e.status <> 'cancelled'
    AND EXISTS (
      SELECT 1 FROM public.shifts sx
      WHERE sx.org_id = p_org_id
        AND sx.event_id = e.id
        AND sx.ends_at > clock_timestamp()
    );

  IF v_remaining_active = 0 THEN
    UPDATE public.event_series
    SET status = 'cancelled'
    WHERE id = p_series_id AND org_id = p_org_id;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'event_series.cancelled',
    'event_series',
    p_series_id,
    jsonb_build_object(
      'cancelled_events', v_cancelled_events,
      'cancelled_shifts', v_cancelled_shifts,
      'cancelled_rsvps', v_cancelled_rsvps,
      'cancelled_waitlists', v_cancelled_waitlists,
      'queued_outbox', v_queued_outbox
    )
  );

  RETURN jsonb_build_object(
    'series_id', p_series_id,
    'cancelled_events', v_cancelled_events,
    'cancelled_shifts', v_cancelled_shifts,
    'cancelled_rsvps', v_cancelled_rsvps,
    'cancelled_waitlists', v_cancelled_waitlists,
    'queued_outbox_count', v_queued_outbox,
    'series_status', CASE WHEN v_remaining_active = 0 THEN 'cancelled' ELSE 'active' END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_recurring_event_series(uuid, uuid, text, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_recurring_event_series(uuid, uuid, text, uuid, boolean)
  TO service_role;

-- 6.4 public.join_shift_waitlist
CREATE FUNCTION public.join_shift_waitlist(
  p_org_id uuid,
  p_event_id uuid,
  p_shift_id uuid,
  p_person_id uuid,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_person_input jsonb
)
RETURNS TABLE (
  outcome text,
  waitlist_entry_id uuid,
  outbox_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event_status text;
  v_shift public.shifts%ROWTYPE;
  v_taken integer;
  v_has_waitlist boolean;
  v_first_name text;
  v_last_name text;
  v_email text;
  v_phone text;
  v_source_code text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_referral_code text;
  v_referrer_person_id uuid;
  v_resolved_person_id uuid;
  v_wl_id uuid;
  v_outbox_id uuid;
BEGIN
  v_first_name := btrim(coalesce(p_person_input ->> 'first_name', ''));
  v_last_name := btrim(coalesce(p_person_input ->> 'last_name', ''));
  v_email := lower(btrim(coalesce(p_person_input ->> 'email', '')));
  v_phone := nullif(btrim(coalesce(p_person_input ->> 'phone', '')), '');

  IF v_first_name = '' OR v_last_name = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required' USING ERRCODE = '22023';
  END IF;

  v_source_code := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'source_code', ''), '[[:cntrl:]]', '', 'g')), 64), '');
  v_utm_source := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_source', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_medium := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_medium', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_campaign := nullif(left(btrim(regexp_replace(coalesce(p_person_input ->> 'utm_campaign', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_referral_code := lower(btrim(regexp_replace(coalesce(p_person_input ->> 'referral_code', ''), '[[:cntrl:]]', '', 'g')));
  IF v_referral_code !~ '^[a-z0-9]{8,24}$' THEN
    v_referral_code := NULL;
  END IF;

  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = p_event_id AND e.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_event_status <> 'published' THEN
    RAISE EXCEPTION 'Event is not accepting waitlist entries' USING ERRCODE = 'P0001';
  END IF;

  -- Lock shift (level 3)
  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = p_event_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_shift.status <> 'active' OR v_shift.starts_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'Shift is no longer accepting waitlist entries' USING ERRCODE = 'P0001';
  END IF;
  IF NOT v_shift.waitlist_enabled THEN
    RAISE EXCEPTION 'Waitlist is not enabled for this shift' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*)::int INTO v_taken
  FROM public.rsvps r
  WHERE r.org_id = p_org_id
    AND r.shift_id = p_shift_id
    AND r.status IN ('confirmed', 'attended', 'no_show');

  v_has_waitlist := private.shift_has_eligible_waitlist(p_org_id, p_shift_id);

  IF (v_shift.capacity IS NULL OR v_taken < v_shift.capacity) AND NOT v_has_waitlist THEN
    RAISE EXCEPTION 'shift_has_open_spots' USING ERRCODE = 'P0001';
  END IF;

  IF v_referral_code IS NOT NULL THEN
    SELECT rp.id INTO v_referrer_person_id
    FROM public.people rp
    WHERE rp.org_id = p_org_id AND rp.referral_code = v_referral_code;

    IF v_referrer_person_id IS NULL THEN
      SELECT pra.person_id INTO v_referrer_person_id
      FROM public.person_referral_aliases pra
      WHERE pra.org_id = p_org_id AND pra.referral_code = v_referral_code;
    END IF;
  END IF;

  -- Safe people upsert: do NOT overwrite existing stored profile fields or opt-outs.
  INSERT INTO public.people (
    id, org_id, first_name, last_name, email, phone,
    reminders_opt_out, sms_consent,
    unsubscribe_key_version, unsubscribe_token_hash,
    source_code, utm_source, utm_medium, utm_campaign, referrer_person_id
  ) VALUES (
    p_person_id, p_org_id, v_first_name, v_last_name, v_email, v_phone,
    false, false,
    p_unsub_key_ver, p_unsub_hash,
    v_source_code, v_utm_source, v_utm_medium, v_utm_campaign,
    CASE WHEN v_referrer_person_id = p_person_id THEN NULL ELSE v_referrer_person_id END
  )
  ON CONFLICT (org_id, lower(email)) DO NOTHING;

  SELECT p.id INTO v_resolved_person_id
  FROM public.people p
  WHERE p.org_id = p_org_id
    AND lower(p.email) = v_email
  FOR UPDATE;

  IF v_referrer_person_id = v_resolved_person_id THEN
    v_referrer_person_id := NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.rsvps r
    WHERE r.org_id = p_org_id
      AND r.shift_id = p_shift_id
      AND r.person_id = v_resolved_person_id
      AND r.status <> 'cancelled'
  ) THEN
    RETURN QUERY SELECT 'already_rsvped'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  SELECT w.id INTO v_wl_id
  FROM public.shift_waitlist_entries w
  WHERE w.org_id = p_org_id
    AND w.shift_id = p_shift_id
    AND w.person_id = v_resolved_person_id
    AND w.status = 'waiting';

  IF v_wl_id IS NOT NULL THEN
    RETURN QUERY SELECT 'already_waiting'::text, v_wl_id, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO public.shift_waitlist_entries (
    org_id, event_id, shift_id, person_id, status,
    source_code, utm_source, utm_medium, utm_campaign, referrer_person_id
  ) VALUES (
    p_org_id, p_event_id, p_shift_id, v_resolved_person_id, 'waiting',
    v_source_code, v_utm_source, v_utm_medium, v_utm_campaign, v_referrer_person_id
  )
  RETURNING id INTO v_wl_id;

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    p_org_id,
    v_resolved_person_id,
    p_event_id,
    'waitlist_joined',
    jsonb_build_object(
      'shift_id', p_shift_id,
      'waitlist_entry_id', v_wl_id
    )
  )
  RETURNING id INTO v_outbox_id;

  RETURN QUERY SELECT 'waitlisted'::text, v_wl_id, v_outbox_id;
END;
$$;

REVOKE ALL ON FUNCTION public.join_shift_waitlist(
  uuid, uuid, uuid, uuid, text, smallint, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_shift_waitlist(
  uuid, uuid, uuid, uuid, text, smallint, jsonb
) TO service_role;

-- 6.5 public.update_shift_settings
CREATE FUNCTION public.update_shift_settings(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_event_id uuid,
  p_shift_id uuid,
  p_capacity integer DEFAULT NULL,
  p_clear_capacity boolean DEFAULT false,
  p_waitlist_enabled boolean DEFAULT NULL,
  p_preallocated_manage_tokens jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_event public.events%ROWTYPE;
  v_shift public.shifts%ROWTYPE;
  v_taken integer;
  v_new_capacity integer;
  v_new_waitlist boolean;
  v_cancelled_waitlists integer := 0;
  v_promoted_count integer := 0;
  v_promoted_outbox uuid[] := ARRAY[]::uuid[];
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  IF p_capacity IS NOT NULL AND p_capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be positive' USING ERRCODE = '22023';
  END IF;

  -- Global Lock Hierarchy: events (2) -> shifts (3)
  SELECT * INTO v_event
  FROM public.events e
  WHERE e.id = p_event_id AND e.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_event.status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot update shifts on a cancelled event' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = p_event_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_shift.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot update a cancelled shift' USING ERRCODE = 'P0001';
  END IF;

  v_new_capacity := CASE
    WHEN coalesce(p_clear_capacity, false) THEN NULL
    WHEN p_capacity IS NOT NULL THEN p_capacity
    ELSE v_shift.capacity
  END;

  IF v_new_capacity IS NOT NULL THEN
    SELECT count(*)::int INTO v_taken
    FROM public.rsvps r
    WHERE r.org_id = p_org_id
      AND r.shift_id = p_shift_id
      AND r.status IN ('confirmed', 'attended', 'no_show');

    IF v_new_capacity < v_taken THEN
      RAISE EXCEPTION 'capacity_below_active_rsvps' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_waitlist := coalesce(p_waitlist_enabled, v_shift.waitlist_enabled);

  -- Detach event from recurring series when individually modified.
  IF v_event.series_id IS NOT NULL AND v_event.series_detached_at IS NULL THEN
    UPDATE public.events
    SET series_detached_at = now(),
        updated_at = now()
    WHERE id = p_event_id AND org_id = p_org_id;
  END IF;

  -- If disabling waitlist, close waiting entries FIRST.
  IF v_shift.waitlist_enabled = true AND v_new_waitlist = false THEN
    UPDATE public.shift_waitlist_entries w
    SET status = 'cancelled',
        updated_at = now()
    WHERE w.org_id = p_org_id
      AND w.shift_id = p_shift_id
      AND w.status = 'waiting';
    GET DIAGNOSTICS v_cancelled_waitlists = ROW_COUNT;
  END IF;

  UPDATE public.shifts
  SET capacity = v_new_capacity,
      waitlist_enabled = v_new_waitlist
  WHERE id = p_shift_id AND org_id = p_org_id;

  -- Promote waitlists when capacity increased and waitlist remains enabled.
  IF v_new_waitlist = true
     AND (
       (v_shift.capacity IS NOT NULL AND v_new_capacity IS NOT NULL AND v_new_capacity > v_shift.capacity)
     ) THEN
    SELECT pw.promoted_count, pw.promoted_outbox_ids
    INTO v_promoted_count, v_promoted_outbox
    FROM private.promote_waitlist_for_shift(
      p_org_id,
      p_shift_id,
      p_preallocated_manage_tokens
    ) pw;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'shift.settings_updated',
    'shift',
    p_shift_id,
    jsonb_build_object(
      'event_id', p_event_id,
      'capacity', v_new_capacity,
      'waitlist_enabled', v_new_waitlist,
      'cancelled_waitlists', v_cancelled_waitlists,
      'promoted_count', coalesce(v_promoted_count, 0)
    )
  );

  RETURN jsonb_build_object(
    'shift_id', p_shift_id,
    'capacity', v_new_capacity,
    'waitlist_enabled', v_new_waitlist,
    'cancelled_waitlists', v_cancelled_waitlists,
    'promoted_count', coalesce(v_promoted_count, 0),
    'promoted_outbox_ids', to_jsonb(coalesce(v_promoted_outbox, ARRAY[]::uuid[]))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_shift_settings(
  uuid, uuid, text, uuid, uuid, integer, boolean, boolean, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_shift_settings(
  uuid, uuid, text, uuid, uuid, integer, boolean, boolean, jsonb
) TO service_role;

-- 6.6 public.create_event_host
CREATE FUNCTION public.create_event_host(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_host_id uuid,
  p_event_id uuid,
  p_person_id uuid,
  p_token_hash text,
  p_key_version smallint,
  p_expires_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_expires timestamptz;
  v_row public.event_hosts%ROWTYPE;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  IF p_host_id IS NULL OR nullif(btrim(coalesce(p_token_hash, '')), '') IS NULL THEN
    RAISE EXCEPTION 'host_id and token_hash are required' USING ERRCODE = '22023';
  END IF;
  IF p_key_version IS NULL OR p_key_version < 1 THEN
    RAISE EXCEPTION 'Invalid key_version' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.events e WHERE e.id = p_event_id AND e.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.people p WHERE p.id = p_person_id AND p.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  v_expires := LEAST(
    coalesce(p_expires_at, clock_timestamp() + interval '30 days'),
    clock_timestamp() + interval '90 days'
  );
  IF v_expires <= clock_timestamp() THEN
    RAISE EXCEPTION 'expires_at must be in the future' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.event_hosts (
    id, org_id, event_id, person_id, created_by_user_id, key_version, token_hash, expires_at
  ) VALUES (
    p_host_id, p_org_id, p_event_id, p_person_id, p_actor_user_id, p_key_version, p_token_hash, v_expires
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'event_host.created',
    'event_host',
    v_row.id,
    jsonb_build_object('event_id', p_event_id, 'person_id', p_person_id)
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'org_id', v_row.org_id,
    'event_id', v_row.event_id,
    'person_id', v_row.person_id,
    'expires_at', v_row.expires_at,
    'revoked_at', v_row.revoked_at,
    'last_used_at', v_row.last_used_at,
    'walkin_count', v_row.walkin_count,
    'created_at', v_row.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_event_host(
  uuid, uuid, text, uuid, uuid, uuid, text, smallint, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_event_host(
  uuid, uuid, text, uuid, uuid, uuid, text, smallint, timestamptz
) TO service_role;

-- 6.7 public.revoke_event_host
CREATE FUNCTION public.revoke_event_host(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_host_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.event_hosts%ROWTYPE;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  SELECT * INTO v_row
  FROM public.event_hosts eh
  WHERE eh.id = p_host_id AND eh.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event host not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_row.revoked_at IS NULL THEN
    UPDATE public.event_hosts
    SET revoked_at = clock_timestamp()
    WHERE id = p_host_id AND org_id = p_org_id
    RETURNING * INTO v_row;

    INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
    VALUES (
      p_org_id,
      p_actor_user_id,
      'event_host.revoked',
      'event_host',
      v_row.id,
      jsonb_build_object('event_id', v_row.event_id)
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_row.id,
    'revoked_at', v_row.revoked_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_event_host(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_event_host(uuid, uuid, text, uuid)
  TO service_role;

-- 6.8 public.get_host_event_roster
CREATE FUNCTION public.get_host_event_roster(
  p_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_host public.event_hosts%ROWTYPE;
  v_org public.orgs%ROWTYPE;
  v_event public.events%ROWTYPE;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_shifts jsonb;
  v_roster jsonb;
BEGIN
  SELECT * INTO v_host
  FROM public.event_hosts eh
  WHERE eh.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_host_token' USING ERRCODE = 'P0002';
  END IF;
  IF v_host.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'host_token_revoked' USING ERRCODE = '42501';
  END IF;
  IF v_host.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'host_token_expired' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_org FROM public.orgs o WHERE o.id = v_host.org_id;
  IF NOT FOUND OR v_org.status <> 'active' THEN
    RAISE EXCEPTION 'org_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_event FROM public.events e WHERE e.id = v_host.event_id AND e.org_id = v_host.org_id;
  IF NOT FOUND OR v_event.status <> 'published' THEN
    RAISE EXCEPTION 'event_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT min(s.starts_at), max(s.ends_at)
  INTO v_earliest, v_latest
  FROM public.shifts s
  WHERE s.org_id = v_host.org_id
    AND s.event_id = v_host.event_id;

  IF v_earliest IS NULL OR v_latest IS NULL
     OR clock_timestamp() < v_earliest - interval '24 hours'
     OR clock_timestamp() > v_latest + interval '24 hours' THEN
    RAISE EXCEPTION 'host_window_closed' USING ERRCODE = '42501';
  END IF;

  UPDATE public.event_hosts
  SET last_used_at = clock_timestamp()
  WHERE id = v_host.id;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'shift_id', s.id,
        'starts_at', s.starts_at,
        'ends_at', s.ends_at,
        'capacity', s.capacity,
        'status', s.status
      )
      ORDER BY s.starts_at ASC, s.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_shifts
  FROM public.shifts s
  WHERE s.org_id = v_host.org_id
    AND s.event_id = v_host.event_id;

  -- Strict PII-minimized roster projection: NO email, NO phone, NO notes, NO cancelled RSVPs.
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'rsvp_id', r.id,
        'shift_id', r.shift_id,
        'first_name', p.first_name,
        'last_name', p.last_name,
        'status', r.status
      )
      ORDER BY lower(p.last_name) ASC, lower(p.first_name) ASC, r.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_roster
  FROM public.rsvps r
  INNER JOIN public.people p
    ON p.id = r.person_id
   AND p.org_id = r.org_id
  WHERE r.org_id = v_host.org_id
    AND r.event_id = v_host.event_id
    AND r.status <> 'cancelled';

  RETURN jsonb_build_object(
    'host_id', v_host.id,
    'org_slug', v_org.slug,
    'org_name', v_org.name,
    'org_timezone', v_org.timezone,
    'event_id', v_event.id,
    'event_title', v_event.title,
    'walkin_count', v_host.walkin_count,
    'shifts', v_shifts,
    'roster', v_roster
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_host_event_roster(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_host_event_roster(text)
  TO service_role;

-- 6.9 public.host_update_rsvp_attendance
CREATE FUNCTION public.host_update_rsvp_attendance(
  p_token_hash text,
  p_rsvp_id uuid,
  p_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_host public.event_hosts%ROWTYPE;
  v_org_status text;
  v_event_status text;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_rsvp public.rsvps%ROWTYPE;
  v_shift_status text;
BEGIN
  IF p_status NOT IN ('confirmed', 'attended', 'no_show') THEN
    RAISE EXCEPTION 'Invalid attendance status' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_host
  FROM public.event_hosts eh
  WHERE eh.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_host_token' USING ERRCODE = 'P0002';
  END IF;
  IF v_host.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'host_token_revoked' USING ERRCODE = '42501';
  END IF;
  IF v_host.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'host_token_expired' USING ERRCODE = '42501';
  END IF;

  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = v_host.org_id;
  IF v_org_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'org_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_host.event_id AND e.org_id = v_host.org_id;
  IF v_event_status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'event_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT min(s.starts_at), max(s.ends_at)
  INTO v_earliest, v_latest
  FROM public.shifts s
  WHERE s.org_id = v_host.org_id AND s.event_id = v_host.event_id;

  IF v_earliest IS NULL OR v_latest IS NULL
     OR clock_timestamp() < v_earliest - interval '24 hours'
     OR clock_timestamp() > v_latest + interval '24 hours' THEN
    RAISE EXCEPTION 'host_window_closed' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rsvp
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = v_host.org_id
    AND r.event_id = v_host.event_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_rsvp.status = 'cancelled' THEN
    RAISE EXCEPTION 'rsvp_cancelled' USING ERRCODE = 'P0001';
  END IF;

  SELECT s.status INTO v_shift_status
  FROM public.shifts s
  WHERE s.id = v_rsvp.shift_id AND s.org_id = v_host.org_id;
  IF v_shift_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'shift_cancelled' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.event_hosts
  SET last_used_at = clock_timestamp()
  WHERE id = v_host.id;

  UPDATE public.rsvps
  SET status = p_status,
      updated_at = now()
  WHERE id = v_rsvp.id AND org_id = v_host.org_id;

  RETURN jsonb_build_object(
    'rsvp_id', v_rsvp.id,
    'shift_id', v_rsvp.shift_id,
    'status', p_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.host_update_rsvp_attendance(text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.host_update_rsvp_attendance(text, uuid, text)
  TO service_role;

-- 6.10 public.host_record_walkin (backed by rsvps_walkin_host_idempotency_uidx)
CREATE FUNCTION public.host_record_walkin(
  p_token_hash text,
  p_shift_id uuid,
  p_idempotency_key text,
  p_person_id uuid,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_host public.event_hosts%ROWTYPE;
  v_org_status text;
  v_event_status text;
  v_earliest timestamptz;
  v_latest timestamptz;
  v_shift public.shifts%ROWTYPE;
  v_existing_replay public.rsvps%ROWTYPE;
  v_taken integer;
  v_first text;
  v_last text;
  v_email text;
  v_phone text;
  v_key text;
  v_resolved_person_id uuid;
  v_existing_rsvp public.rsvps%ROWTYPE;
  v_rsvp_id uuid;
BEGIN
  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF char_length(v_key) NOT BETWEEN 8 AND 128 THEN
    RAISE EXCEPTION 'idempotency_key must be between 8 and 128 characters' USING ERRCODE = '22023';
  END IF;

  v_first := btrim(coalesce(p_first_name, ''));
  v_last := btrim(coalesce(p_last_name, ''));
  v_email := lower(btrim(coalesce(p_email, '')));
  v_phone := nullif(btrim(coalesce(p_phone, '')), '');

  IF v_first = '' OR v_last = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_host
  FROM public.event_hosts eh
  WHERE eh.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_host_token' USING ERRCODE = 'P0002';
  END IF;
  IF v_host.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'host_token_revoked' USING ERRCODE = '42501';
  END IF;
  IF v_host.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'host_token_expired' USING ERRCODE = '42501';
  END IF;

  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = v_host.org_id;
  IF v_org_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'org_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_host.event_id AND e.org_id = v_host.org_id;
  IF v_event_status IS DISTINCT FROM 'published' THEN
    RAISE EXCEPTION 'event_unavailable' USING ERRCODE = '42501';
  END IF;

  SELECT min(s.starts_at), max(s.ends_at)
  INTO v_earliest, v_latest
  FROM public.shifts s
  WHERE s.org_id = v_host.org_id AND s.event_id = v_host.event_id;

  IF v_earliest IS NULL OR v_latest IS NULL
     OR clock_timestamp() < v_earliest - interval '24 hours'
     OR clock_timestamp() > v_latest + interval '24 hours' THEN
    RAISE EXCEPTION 'host_window_closed' USING ERRCODE = '42501';
  END IF;

  -- Atomic idempotent replay check backed by rsvps_walkin_host_idempotency_uidx.
  SELECT * INTO v_existing_replay
  FROM public.rsvps r
  WHERE r.walkin_host_id = v_host.id
    AND r.walkin_idempotency_key = v_key;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'rsvp_id', v_existing_replay.id,
      'shift_id', v_existing_replay.shift_id,
      'first_name', v_first,
      'last_name', v_last,
      'status', v_existing_replay.status,
      'replayed', true,
      'walkin_count', v_host.walkin_count
    );
  END IF;

  IF v_host.walkin_count >= 100 THEN
    RAISE EXCEPTION 'walkin_limit_reached' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = v_host.event_id
    AND s.org_id = v_host.org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_shift.status <> 'active' THEN
    RAISE EXCEPTION 'shift_cancelled' USING ERRCODE = 'P0001';
  END IF;

  -- Never overwrite or reveal an existing person's stored profile data or opt-ins.
  INSERT INTO public.people (
    id, org_id, first_name, last_name, email, phone,
    reminders_opt_out, sms_consent, broadcast_opt_out, broadcast_opt_out_at,
    unsubscribe_key_version, unsubscribe_token_hash
  ) VALUES (
    p_person_id, v_host.org_id, v_first, v_last, v_email, v_phone,
    true, false, true, clock_timestamp(),
    p_unsub_key_ver, p_unsub_hash
  )
  ON CONFLICT (org_id, lower(email)) DO NOTHING;

  SELECT p.id INTO v_resolved_person_id
  FROM public.people p
  WHERE p.org_id = v_host.org_id
    AND lower(p.email) = v_email;

  SELECT * INTO v_existing_rsvp
  FROM public.rsvps r
  WHERE r.org_id = v_host.org_id
    AND r.shift_id = p_shift_id
    AND r.person_id = v_resolved_person_id
    AND r.status <> 'cancelled'
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.rsvps
    SET status = 'attended',
        walkin_host_id = coalesce(walkin_host_id, v_host.id),
        walkin_idempotency_key = coalesce(walkin_idempotency_key, v_key),
        updated_at = now()
    WHERE id = v_existing_rsvp.id AND org_id = v_host.org_id;
    v_rsvp_id := v_existing_rsvp.id;
  ELSE
    IF v_shift.capacity IS NOT NULL THEN
      SELECT count(*)::int INTO v_taken
      FROM public.rsvps r
      WHERE r.org_id = v_host.org_id
        AND r.shift_id = p_shift_id
        AND r.status IN ('confirmed', 'attended', 'no_show');

      IF v_taken >= v_shift.capacity THEN
        RAISE EXCEPTION 'shift_full' USING ERRCODE = 'P0001';
      END IF;
    END IF;

    INSERT INTO public.rsvps (
      org_id, event_id, shift_id, person_id, status,
      walkin_host_id, walkin_idempotency_key
    ) VALUES (
      v_host.org_id, v_host.event_id, p_shift_id, v_resolved_person_id, 'attended',
      v_host.id, v_key
    )
    RETURNING id INTO v_rsvp_id;
  END IF;

  UPDATE public.event_hosts
  SET walkin_count = walkin_count + 1,
      last_used_at = clock_timestamp()
  WHERE id = v_host.id
  RETURNING walkin_count INTO v_host.walkin_count;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    v_host.org_id,
    NULL,
    'host.walkin_recorded',
    'rsvp',
    v_rsvp_id,
    jsonb_build_object(
      'host_id', v_host.id,
      'event_id', v_host.event_id,
      'shift_id', p_shift_id
    )
  );

  -- Echo submitted name ONLY — never leak existing stored person fields.
  RETURN jsonb_build_object(
    'rsvp_id', v_rsvp_id,
    'shift_id', p_shift_id,
    'first_name', v_first,
    'last_name', v_last,
    'status', 'attended',
    'replayed', false,
    'walkin_count', v_host.walkin_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.host_record_walkin(
  text, uuid, text, uuid, text, smallint, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.host_record_walkin(
  text, uuid, text, uuid, text, smallint, text, text, text, text
) TO service_role;

-- 6.11 public.log_supporter_touch_with_followup
CREATE FUNCTION public.log_supporter_touch_with_followup(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_title text,
  p_notes text DEFAULT '',
  p_occurred_on date DEFAULT NULL,
  p_next_follow_up_at timestamptz DEFAULT NULL,
  p_next_follow_up_note text DEFAULT NULL,
  p_clear_follow_up boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_occurred_on date;
  v_creator_person_id uuid;
  v_activity_id uuid;
  v_note text;
  v_title text;
  v_follow_up_at timestamptz;
  v_follow_up_note text;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  v_title := btrim(coalesce(p_title, ''));
  IF char_length(v_title) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'title must be between 1 and 160 characters' USING ERRCODE = '22023';
  END IF;
  v_note := left(coalesce(p_notes, ''), 2000);
  v_follow_up_note := nullif(btrim(coalesce(p_next_follow_up_note, '')), '');
  IF v_follow_up_note IS NOT NULL AND char_length(v_follow_up_note) > 500 THEN
    RAISE EXCEPTION 'next_follow_up_note must be at most 500 characters' USING ERRCODE = '22023';
  END IF;

  SELECT o.timezone INTO v_org_tz FROM public.orgs o WHERE o.id = p_org_id;
  v_occurred_on := coalesce(p_occurred_on, (now() AT TIME ZONE v_org_tz)::date);

  PERFORM 1
  FROM public.people p
  WHERE p.id = p_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT pa.person_id INTO v_creator_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id AND pa.user_id = p_actor_user_id;

  INSERT INTO public.supporter_activities (
    org_id,
    person_id,
    activity_type,
    status,
    occurred_on,
    title,
    notes,
    visibility,
    created_by,
    created_by_person_id
  ) VALUES (
    p_org_id,
    p_person_id,
    'outreach_touch',
    'completed',
    v_occurred_on,
    v_title,
    v_note,
    'staff_only',
    p_actor_user_id,
    v_creator_person_id
  )
  RETURNING id INTO v_activity_id;

  IF coalesce(p_clear_follow_up, false) THEN
    v_follow_up_at := NULL;
    v_follow_up_note := NULL;
    UPDATE public.people
    SET next_follow_up_at = NULL,
        next_follow_up_note = NULL
    WHERE id = p_person_id AND org_id = p_org_id;
  ELSE
    UPDATE public.people
    SET next_follow_up_at = coalesce(p_next_follow_up_at, next_follow_up_at),
        next_follow_up_note = CASE
          WHEN p_next_follow_up_note IS NOT NULL THEN v_follow_up_note
          ELSE next_follow_up_note
        END
    WHERE id = p_person_id AND org_id = p_org_id
    RETURNING next_follow_up_at, next_follow_up_note INTO v_follow_up_at, v_follow_up_note;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'supporter.touch_logged',
    'person',
    p_person_id,
    jsonb_build_object(
      'activity_id', v_activity_id,
      'cleared_follow_up', coalesce(p_clear_follow_up, false),
      'has_next_follow_up', (v_follow_up_at IS NOT NULL)
    )
  );

  RETURN jsonb_build_object(
    'activity_id', v_activity_id,
    'person_id', p_person_id,
    'next_follow_up_at', v_follow_up_at,
    'next_follow_up_note', v_follow_up_note
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_supporter_touch_with_followup(
  uuid, uuid, text, uuid, text, text, date, timestamptz, text, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_supporter_touch_with_followup(
  uuid, uuid, text, uuid, text, text, date, timestamptz, text, boolean
) TO service_role;

-- 6.12 public.bulk_update_supporters (all-or-nothing, 1..500 deduplicated IDs, locks people id ASC)
CREATE FUNCTION public.bulk_update_supporters(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_ids uuid[],
  p_action text,
  p_tag_ids uuid[] DEFAULT NULL,
  p_owner_person_id uuid DEFAULT NULL,
  p_next_follow_up_at timestamptz DEFAULT NULL,
  p_next_follow_up_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_dedup_ids uuid[];
  v_count integer;
  v_found_count integer;
  v_tag_ids uuid[];
  v_tag_count integer;
  v_valid_tags integer;
  v_affected integer := 0;
  v_note text;
  v_overflow_person uuid;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  IF p_action NOT IN ('add_tags', 'remove_tags', 'assign_owner', 'set_follow_up') THEN
    RAISE EXCEPTION 'Invalid bulk action' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(DISTINCT pid ORDER BY pid ASC), ARRAY[]::uuid[])
  INTO v_dedup_ids
  FROM unnest(coalesce(p_person_ids, ARRAY[]::uuid[])) AS pid
  WHERE pid IS NOT NULL;

  v_count := cardinality(v_dedup_ids);
  IF v_count < 1 OR v_count > 500 THEN
    RAISE EXCEPTION 'person_ids must contain between 1 and 500 unique IDs' USING ERRCODE = '22023';
  END IF;

  -- Lock ALL target people in id ASC order first (all-or-nothing).
  SELECT count(*)::int INTO v_found_count
  FROM (
    SELECT p.id
    FROM public.people p
    WHERE p.org_id = p_org_id
      AND p.id = ANY(v_dedup_ids)
    ORDER BY p.id ASC
    FOR UPDATE
  ) locked;

  IF v_found_count <> v_count THEN
    RAISE EXCEPTION 'One or more supporters not found in organization' USING ERRCODE = 'P0002';
  END IF;

  IF p_action IN ('add_tags', 'remove_tags') THEN
    SELECT coalesce(array_agg(DISTINCT tid ORDER BY tid ASC), ARRAY[]::uuid[])
    INTO v_tag_ids
    FROM unnest(coalesce(p_tag_ids, ARRAY[]::uuid[])) AS tid
    WHERE tid IS NOT NULL;

    v_tag_count := cardinality(v_tag_ids);
    IF v_tag_count < 1 OR v_tag_count > 20 THEN
      RAISE EXCEPTION 'tag_ids must contain between 1 and 20 unique IDs' USING ERRCODE = '22023';
    END IF;

    SELECT count(*)::int INTO v_valid_tags
    FROM public.supporter_tags st
    WHERE st.org_id = p_org_id
      AND st.id = ANY(v_tag_ids);

    IF v_valid_tags <> v_tag_count THEN
      RAISE EXCEPTION 'One or more tags not found in organization' USING ERRCODE = 'P0002';
    END IF;

    IF p_action = 'add_tags' THEN
      -- Check 20-tag cap AFTER locking all target people rows.
      SELECT pid INTO v_overflow_person
      FROM (
        SELECT
          pid,
          (
            SELECT count(DISTINCT combined_tid)::int
            FROM (
              SELECT pt.tag_id AS combined_tid
              FROM public.person_tags pt
              WHERE pt.org_id = p_org_id AND pt.person_id = pid
              UNION
              SELECT unnest(v_tag_ids) AS combined_tid
            ) u
          ) AS total_tags
        FROM unnest(v_dedup_ids) AS pid
      ) checked
      WHERE checked.total_tags > 20
      LIMIT 1;

      IF v_overflow_person IS NOT NULL THEN
        RAISE EXCEPTION 'tag_limit_exceeded' USING ERRCODE = 'P0001';
      END IF;

      INSERT INTO public.person_tags (org_id, person_id, tag_id, created_by)
      SELECT p_org_id, pid, tid, p_actor_user_id
      FROM unnest(v_dedup_ids) AS pid
      CROSS JOIN unnest(v_tag_ids) AS tid
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS v_affected = ROW_COUNT;
    ELSE
      DELETE FROM public.person_tags pt
      WHERE pt.org_id = p_org_id
        AND pt.person_id = ANY(v_dedup_ids)
        AND pt.tag_id = ANY(v_tag_ids);
      GET DIAGNOSTICS v_affected = ROW_COUNT;
    END IF;

  ELSIF p_action = 'assign_owner' THEN
    IF p_owner_person_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.people op
        WHERE op.id = p_owner_person_id AND op.org_id = p_org_id
      ) THEN
        RAISE EXCEPTION 'Owner supporter not found in organization' USING ERRCODE = 'P0002';
      END IF;
    END IF;

    UPDATE public.people p
    SET owner_person_id = CASE
      WHEN p.id = p_owner_person_id THEN NULL
      ELSE p_owner_person_id
    END
    WHERE p.org_id = p_org_id
      AND p.id = ANY(v_dedup_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;

  ELSIF p_action = 'set_follow_up' THEN
    v_note := nullif(btrim(coalesce(p_next_follow_up_note, '')), '');
    IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'next_follow_up_note must be at most 500 characters' USING ERRCODE = '22023';
    END IF;

    UPDATE public.people p
    SET next_follow_up_at = p_next_follow_up_at,
        next_follow_up_note = CASE
          WHEN p_next_follow_up_at IS NULL THEN NULL
          ELSE v_note
        END
    WHERE p.org_id = p_org_id
      AND p.id = ANY(v_dedup_ids);
    GET DIAGNOSTICS v_affected = ROW_COUNT;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id,
    p_actor_user_id,
    'people.bulk_updated',
    'org',
    p_org_id,
    jsonb_build_object(
      'bulk_action', p_action,
      'person_count', v_count,
      'affected_rows', v_affected
    )
  );

  RETURN jsonb_build_object(
    'action', p_action,
    'person_count', v_count,
    'affected_rows', v_affected
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_update_supporters(
  uuid, uuid, text, uuid[], text, uuid[], uuid, timestamptz, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_update_supporters(
  uuid, uuid, text, uuid[], text, uuid[], uuid, timestamptz, text
) TO service_role;

-- 6.13 public.seed_starter_segments_for_org
CREATE FUNCTION public.seed_starter_segments_for_org(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_inserted integer := 0;
  v_segments jsonb;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  WITH starter_defs (name, description, filter_spec) AS (
    VALUES
      (
        'New signups (last 7 days)',
        'Supporters added in the past 7 days ready for a welcome outreach.',
        '{"created_within_days": 7}'::jsonb
      ),
      (
        'First-time RSVPs (not yet attended)',
        'Supporters who have signed up for a shift but have not yet attended.',
        '{"engagement_stage": "signed_up"}'::jsonb
      ),
      (
        'Recent no-shows to re-engage',
        'Supporters with a no-show RSVP who can be invited to an upcoming shift.',
        '{"rsvp_status": "no_show"}'::jsonb
      ),
      (
        'Core volunteers (3+ attended)',
        'High-trust volunteers who have attended 3 or more shifts.',
        '{"attended_min": 3}'::jsonb
      ),
      (
        'Follow-ups due this week',
        'Supporters with an organizer follow-up due in the next 7 days.',
        '{"followup_due_within_days": 7}'::jsonb
      )
  ),
  inserted AS (
    INSERT INTO public.saved_segments (
      org_id, name, description, filter_spec, requires_financial_access, created_by
    )
    SELECT
      p_org_id, d.name, d.description, d.filter_spec, false, p_actor_user_id
    FROM starter_defs d
    ON CONFLICT (org_id, lower(name)) DO NOTHING
    RETURNING id
  )
  SELECT count(*)::int INTO v_inserted FROM inserted;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', ss.id,
        'name', ss.name,
        'filter_spec', ss.filter_spec
      )
      ORDER BY lower(ss.name) ASC
    ),
    '[]'::jsonb
  )
  INTO v_segments
  FROM public.saved_segments ss
  WHERE ss.org_id = p_org_id
    AND lower(ss.name) IN (
      'new signups (last 7 days)',
      'first-time rsvps (not yet attended)',
      'recent no-shows to re-engage',
      'core volunteers (3+ attended)',
      'follow-ups due this week'
    );

  IF v_inserted > 0 THEN
    INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
    VALUES (
      p_org_id,
      p_actor_user_id,
      'segments.starters_seeded',
      'org',
      p_org_id,
      jsonb_build_object('inserted_count', v_inserted)
    );
  END IF;

  RETURN jsonb_build_object(
    'inserted_count', v_inserted,
    'segments', v_segments
  );
END;
$$;

REVOKE ALL ON FUNCTION public.seed_starter_segments_for_org(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_starter_segments_for_org(uuid, uuid, text)
  TO service_role;

-- 6.14 public.upsert_supporter_from_join_form (zero-mutation anti-enumeration)
CREATE FUNCTION public.upsert_supporter_from_join_form(
  p_org_id uuid,
  p_person_id uuid,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_input jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_first text;
  v_last text;
  v_email text;
  v_phone text;
  v_ward text;
  v_lang text;
  v_availability text[];
  v_interests text[];
  v_pcm text;
  v_opt_in boolean;
  v_source_code text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_referral_code text;
  v_referrer_person_id uuid;
  v_outbox_id uuid;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  v_first := btrim(coalesce(p_input ->> 'first_name', ''));
  v_last := btrim(coalesce(p_input ->> 'last_name', ''));
  v_email := lower(btrim(coalesce(p_input ->> 'email', '')));
  IF v_first = '' OR v_last = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent signups for the same (org_id, lower(email)).
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_org_id::text || ':' || v_email, 0)
  );

  -- Existing email: ZERO mutations on people, NO welcome email, identical public response.
  IF EXISTS (
    SELECT 1 FROM public.people p
    WHERE p.org_id = p_org_id AND lower(p.email) = v_email
  ) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'created', false,
      'outbox_id', NULL::uuid
    );
  END IF;

  v_phone := nullif(btrim(coalesce(p_input ->> 'phone', '')), '');
  v_ward := nullif(left(btrim(coalesce(p_input ->> 'ward_precinct', '')), 64), '');
  v_lang := nullif(left(btrim(coalesce(p_input ->> 'preferred_language', '')), 32), '');
  v_pcm := nullif(btrim(coalesce(p_input ->> 'preferred_contact_method', '')), '');
  IF v_pcm IS NOT NULL AND v_pcm NOT IN ('email', 'phone', 'sms', 'any') THEN
    v_pcm := NULL;
  END IF;
  v_opt_in := coalesce((p_input ->> 'email_updates_opt_in')::boolean, false);

  v_availability := private.normalize_supporter_text_array(
    CASE
      WHEN p_input ? 'availability' AND jsonb_typeof(p_input -> 'availability') = 'array'
        THEN ARRAY(SELECT jsonb_array_elements_text(p_input -> 'availability'))
      ELSE '{}'::text[]
    END,
    14
  );
  v_interests := private.normalize_supporter_text_array(
    CASE
      WHEN p_input ? 'interests' AND jsonb_typeof(p_input -> 'interests') = 'array'
        THEN ARRAY(SELECT jsonb_array_elements_text(p_input -> 'interests'))
      ELSE '{}'::text[]
    END,
    20
  );

  v_source_code := nullif(left(btrim(regexp_replace(coalesce(p_input ->> 'source_code', ''), '[[:cntrl:]]', '', 'g')), 64), '');
  v_utm_source := nullif(left(btrim(regexp_replace(coalesce(p_input ->> 'utm_source', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_medium := nullif(left(btrim(regexp_replace(coalesce(p_input ->> 'utm_medium', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_utm_campaign := nullif(left(btrim(regexp_replace(coalesce(p_input ->> 'utm_campaign', ''), '[[:cntrl:]]', '', 'g')), 100), '');
  v_referral_code := lower(btrim(regexp_replace(coalesce(p_input ->> 'referral_code', ''), '[[:cntrl:]]', '', 'g')));
  IF v_referral_code !~ '^[a-z0-9]{8,24}$' THEN
    v_referral_code := NULL;
  END IF;

  IF v_referral_code IS NOT NULL THEN
    SELECT rp.id INTO v_referrer_person_id
    FROM public.people rp
    WHERE rp.org_id = p_org_id AND rp.referral_code = v_referral_code;

    IF v_referrer_person_id IS NULL THEN
      SELECT pra.person_id INTO v_referrer_person_id
      FROM public.person_referral_aliases pra
      WHERE pra.org_id = p_org_id AND pra.referral_code = v_referral_code;
    END IF;

    IF v_referrer_person_id = p_person_id THEN
      v_referrer_person_id := NULL;
    END IF;
  END IF;

  INSERT INTO public.people (
    id,
    org_id,
    first_name,
    last_name,
    email,
    phone,
    ward_precinct,
    preferred_language,
    availability,
    interests,
    preferred_contact_method,
    reminders_opt_out,
    broadcast_opt_out,
    broadcast_opt_out_at,
    sms_consent,
    unsubscribe_key_version,
    unsubscribe_token_hash,
    source_code,
    utm_source,
    utm_medium,
    utm_campaign,
    referrer_person_id
  ) VALUES (
    p_person_id,
    p_org_id,
    v_first,
    v_last,
    v_email,
    v_phone,
    v_ward,
    v_lang,
    v_availability,
    v_interests,
    v_pcm,
    false,
    NOT v_opt_in,
    CASE WHEN v_opt_in THEN NULL ELSE clock_timestamp() END,
    false,
    p_unsub_key_ver,
    p_unsub_hash,
    v_source_code,
    v_utm_source,
    v_utm_medium,
    v_utm_campaign,
    v_referrer_person_id
  );

  INSERT INTO public.email_outbox (org_id, person_id, event_id, kind, payload)
  VALUES (
    p_org_id,
    p_person_id,
    NULL,
    'join_welcome',
    jsonb_build_object(
      'source_code', v_source_code
    )
  )
  RETURNING id INTO v_outbox_id;

  RETURN jsonb_build_object(
    'ok', true,
    'created', true,
    'outbox_id', v_outbox_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_supporter_from_join_form(
  uuid, uuid, text, smallint, jsonb
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_supporter_from_join_form(
  uuid, uuid, text, smallint, jsonb
) TO service_role;

-- 6.15 public.ensure_supporter_referral_code (supporter self-service lazy provisioning)
CREATE FUNCTION public.ensure_supporter_referral_code(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_candidate_code text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_person_id uuid;
  v_existing text;
  v_code text;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;

  SELECT pa.person_id INTO v_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id AND pa.user_id = p_actor_user_id;

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'No linked supporter account for this organization' USING ERRCODE = '42501';
  END IF;

  SELECT p.referral_code INTO v_existing
  FROM public.people p
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  v_code := lower(btrim(coalesce(p_candidate_code, '')));
  IF v_code !~ '^[a-z0-9]{8}$' THEN
    RAISE EXCEPTION 'Invalid referral_code format' USING ERRCODE = '22023';
  END IF;

  -- Check uniqueness across BOTH people.referral_code and person_referral_aliases.
  IF EXISTS (
    SELECT 1 FROM public.people p
    WHERE p.org_id = p_org_id AND p.referral_code = v_code
  ) OR EXISTS (
    SELECT 1 FROM public.person_referral_aliases pra
    WHERE pra.org_id = p_org_id AND pra.referral_code = v_code
  ) THEN
    RAISE EXCEPTION 'referral_code_collision' USING ERRCODE = '23505';
  END IF;

  UPDATE public.people p
  SET referral_code = v_code
  WHERE p.id = v_person_id AND p.org_id = p_org_id;

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_supporter_referral_code(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_supporter_referral_code(uuid, uuid, text)
  TO service_role;
