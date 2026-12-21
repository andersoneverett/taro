-- Stage 3 Migration: Locked-down service_role RPCs for Events & Shifts
-- Governing spec: docs/v0-build-spec.md Sections 5 & 6 & AGENTS.md Rule 4

-- ---------------------------------------------------------------------------
-- 1. duplicate_event(p_org_id, p_event_id, p_actor_id, p_new_shifts jsonb)
--    Atomically copies event, event_private_details, and shifted active shifts
--    into a new draft event.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.duplicate_event(
  p_org_id uuid,
  p_event_id uuid,
  p_actor_id uuid,
  p_new_shifts jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_source public.events%ROWTYPE;
  v_new_event_id uuid;
  v_join_url text;
  v_shift jsonb;
  v_starts_at timestamptz;
  v_ends_at timestamptz;
  v_capacity integer;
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

  SELECT * INTO v_source
  FROM public.events e
  WHERE e.id = p_event_id
    AND e.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF p_new_shifts IS NULL OR jsonb_typeof(p_new_shifts) <> 'array' THEN
    RAISE EXCEPTION 'p_new_shifts must be a JSON array'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.events (
    org_id,
    created_by,
    title,
    description,
    event_type,
    location_type,
    address_text,
    address_public,
    visibility,
    status,
    host_name
  ) VALUES (
    p_org_id,
    p_actor_id,
    v_source.title,
    v_source.description,
    v_source.event_type,
    v_source.location_type,
    v_source.address_text,
    v_source.address_public,
    v_source.visibility,
    'draft',
    v_source.host_name
  )
  RETURNING id INTO v_new_event_id;

  SELECT epd.join_url INTO v_join_url
  FROM public.event_private_details epd
  WHERE epd.event_id = p_event_id
    AND epd.org_id = p_org_id;

  IF FOUND THEN
    INSERT INTO public.event_private_details (event_id, org_id, join_url)
    VALUES (v_new_event_id, p_org_id, v_join_url);
  END IF;

  FOR v_shift IN SELECT value FROM jsonb_array_elements(p_new_shifts)
  LOOP
    IF jsonb_typeof(v_shift) <> 'object' THEN
      RAISE EXCEPTION 'Each shift entry must be a JSON object'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_starts_at := (v_shift ->> 'starts_at')::timestamptz;
    v_ends_at := (v_shift ->> 'ends_at')::timestamptz;

    IF v_starts_at IS NULL OR v_ends_at IS NULL OR v_ends_at <= v_starts_at THEN
      RAISE EXCEPTION 'Each duplicated shift must have valid starts_at < ends_at'
        USING ERRCODE = 'check_violation';
    END IF;

    IF v_shift ? 'capacity' AND jsonb_typeof(v_shift -> 'capacity') <> 'null' THEN
      v_capacity := (v_shift ->> 'capacity')::integer;
      IF v_capacity <= 0 THEN
        RAISE EXCEPTION 'Shift capacity must be a positive integer or null'
          USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      v_capacity := NULL;
    END IF;

    INSERT INTO public.shifts (
      event_id,
      org_id,
      starts_at,
      ends_at,
      capacity,
      status,
      sequence
    ) VALUES (
      v_new_event_id,
      p_org_id,
      v_starts_at,
      v_ends_at,
      v_capacity,
      'active',
      0
    );
  END LOOP;

  RETURN v_new_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.duplicate_event(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.duplicate_event(uuid, uuid, uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. update_shift_times(p_org_id, p_shift_id, p_starts_at, p_ends_at)
--    Updates times, increments shifts.sequence, and enqueues shift_changed rows
--    in email_outbox for all confirmed RSVPs with uniform Stage 5 .ics payload.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_shift_times(
  p_org_id uuid,
  p_shift_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz
)
RETURNS TABLE (
  shift_id uuid,
  sequence integer,
  queued_outbox_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event_status text;
  v_shift public.shifts%ROWTYPE;
  v_new_sequence integer;
  v_queued_count integer := 0;
BEGIN
  IF p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at THEN
    RAISE EXCEPTION 'Shift ends_at must be after starts_at'
      USING ERRCODE = 'check_violation';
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

  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_shift.status <> 'active' THEN
    RAISE EXCEPTION 'Cannot update times on a cancelled shift'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = v_shift.event_id
    AND e.org_id = p_org_id;

  IF NOT FOUND OR v_event_status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot update shift on a cancelled event'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.shifts
  SET starts_at = p_starts_at,
      ends_at = p_ends_at,
      sequence = public.shifts.sequence + 1
  WHERE id = p_shift_id
    AND org_id = p_org_id
  RETURNING public.shifts.sequence INTO v_new_sequence;

  WITH inserted AS (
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
        'shift_ids', jsonb_build_array(p_shift_id),
        'rsvp_ids', jsonb_build_array(r.id),
        'shifts', jsonb_build_array(
          jsonb_build_object(
            'shift_id', p_shift_id,
            'sequence', v_new_sequence,
            'starts_at', p_starts_at,
            'ends_at', p_ends_at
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

  RETURN QUERY SELECT p_shift_id, v_new_sequence, v_queued_count;
END;
$$;

REVOKE ALL ON FUNCTION public.update_shift_times(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_shift_times(uuid, uuid, timestamptz, timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. cancel_shift(p_org_id, p_shift_id)
--    Marks shift cancelled, increments sequence, enqueues shift_cancelled rows
--    for future confirmed RSVPs, transitions them to cancelled, and preserves
--    past attended/no_show records.
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- 4. cancel_event(p_org_id, p_event_id)
--    Marks event and active shifts cancelled, increments shift sequence values,
--    enqueues one consolidated event_cancelled row per person with future
--    confirmed RSVPs, transitions those future confirmed RSVPs to cancelled,
--    and preserves past attended/no_show records.
-- ---------------------------------------------------------------------------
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

  UPDATE public.events
  SET status = 'cancelled',
      updated_at = now()
  WHERE id = p_event_id
    AND org_id = p_org_id;

  -- Lock active shifts deterministically before cancelling and bumping sequence.
  PERFORM s.id
  FROM public.shifts s
  WHERE s.event_id = p_event_id
    AND s.org_id = p_org_id
    AND s.status = 'active'
  ORDER BY s.id ASC
  FOR UPDATE;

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
