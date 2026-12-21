-- Stage 4 Migration: Locked-down service_role RPCs for Rate Limiting & Atomic RSVPs
-- Governing spec: docs/v0-build-spec.md Sections 5, 6, 7 & AGENTS.md Rule 4

-- ---------------------------------------------------------------------------
-- 1. check_and_increment_rate_limit(p_key, p_limit, p_window_seconds)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_and_increment_rate_limit(
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_key IS NULL OR btrim(p_key) = '' THEN
    RAISE EXCEPTION 'p_key must be non-empty'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_limit IS NULL OR p_limit <= 0 THEN
    RAISE EXCEPTION 'p_limit must be positive'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_window_seconds IS NULL OR p_window_seconds <= 0 THEN
    RAISE EXCEPTION 'p_window_seconds must be positive'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.rate_limits (key, count, window_expires_at)
  VALUES (p_key, 1, now() + make_interval(secs => p_window_seconds))
  ON CONFLICT (key) DO UPDATE
    SET count = CASE
          WHEN public.rate_limits.window_expires_at <= now() THEN 1
          ELSE public.rate_limits.count + 1
        END,
        window_expires_at = CASE
          WHEN public.rate_limits.window_expires_at <= now()
            THEN now() + make_interval(secs => p_window_seconds)
          ELSE public.rate_limits.window_expires_at
        END
  RETURNING count INTO v_count;

  RETURN v_count <= p_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.check_and_increment_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_increment_rate_limit(text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. create_or_update_rsvp(...)
--    All-or-nothing multi-shift RSVP with sorted FOR UPDATE shift locking,
--    taken = confirmed + attended + no_show, strict full-shift anti-enumeration
--    (returns outcome = 'shift_full' for BOTH new and existing emails while
--    still committing confirm_resend for existing active attendees), and safe
--    people upsert (never overwriting first_name, last_name, non-null phone,
--    reminders_opt_out, sms_consent, or attended/no_show).
-- ---------------------------------------------------------------------------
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

  -- Lock requested shifts in deterministic sorted id order to prevent deadlocks.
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
    SELECT s.id, s.status, s.ends_at, s.capacity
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
      END IF;
    END IF;
  END LOOP;

  -- Check if person already exists in this org.
  SELECT p.id INTO v_existing_person_id
  FROM public.people p
  WHERE p.org_id = p_org_id
    AND lower(p.email) = v_email
  FOR UPDATE;

  -- Adjustment #1: ALWAYS return outcome = 'shift_full' whenever ANY requested shift
  -- has taken >= capacity (even if caller already holds an active RSVP on that shift)
  -- to prevent email enumeration. Still commit confirm_resend for existing active attendees.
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

  -- Safe people upsert: keep existing id, first_name, last_name, non-null phone,
  -- reminders_opt_out, sms_consent, unsubscribe_key_version, and unsubscribe_token_hash.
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
    unsubscribe_token_hash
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
    p_unsub_hash
  )
  ON CONFLICT (org_id, lower(email)) DO UPDATE
    SET phone = COALESCE(public.people.phone, EXCLUDED.phone)
  RETURNING id INTO v_person_id;

  -- Insert confirmed RSVPs for shifts where caller does not already hold an active RSVP
  -- (status <> 'cancelled', allowing re-RSVP after cancellation while preserving attended/no_show).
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
      INSERT INTO public.rsvps (org_id, event_id, shift_id, person_id, status)
      VALUES (p_org_id, p_event_id, v_shift_id, v_person_id, 'confirmed');
      v_newly_inserted := v_newly_inserted + 1;
    END IF;
  END LOOP;

  -- Insert new manage token row (earlier manage links remain valid).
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

REVOKE ALL ON FUNCTION public.create_or_update_rsvp(uuid, uuid, uuid, text, smallint, uuid, text, smallint, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_or_update_rsvp(uuid, uuid, uuid, text, smallint, uuid, text, smallint, jsonb, uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. cancel_rsvp(p_manage_token_hash, p_min_key_ver, p_shift_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_rsvp(
  p_manage_token_hash text,
  p_min_key_ver smallint,
  p_shift_id uuid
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

  -- Dynamic expiry: MAX(shifts.ends_at) + 72 hours.
  SELECT max(s.ends_at) INTO v_max_ends_at
  FROM public.shifts s
  WHERE s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id;

  IF v_max_ends_at IS NULL OR now() > v_max_ends_at + interval '72 hours' THEN
    RAISE EXCEPTION 'Manage link has expired'
      USING ERRCODE = 'check_violation';
  END IF;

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

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id;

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

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_rsvp(text, smallint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_rsvp(text, smallint, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. change_rsvp_shifts(p_manage_token_hash, p_min_key_ver, p_target_shift_ids)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.change_rsvp_shifts(
  p_manage_token_hash text,
  p_min_key_ver smallint,
  p_target_shift_ids uuid[]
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

  -- Lock union of target and existing active shifts in deterministic sorted order.
  PERFORM s.id
  FROM public.shifts s
  WHERE s.id = ANY(v_union_ids)
    AND s.event_id = v_token.event_id
    AND s.org_id = v_token.org_id
  ORDER BY s.id ASC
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

  -- Validate every newly added shift is active, not ended, and has available capacity.
  FOR v_shift IN
    SELECT s.id, s.status, s.ends_at, s.capacity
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
      END IF;
    END IF;
  END LOOP;

  -- Cancel confirmed RSVPs NOT in p_target_shift_ids (never touch attended/no_show).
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
  SELECT coalesce(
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
  )
  INTO v_cancelled_shifts_json
  FROM cancelled_rows c;

  -- Add confirmed RSVPs for newly added target shifts (re-RSVP after cancel allowed).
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

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_active_ids;
END;
$$;

REVOKE ALL ON FUNCTION public.change_rsvp_shifts(text, smallint, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_rsvp_shifts(text, smallint, uuid[]) TO service_role;
