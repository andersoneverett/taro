-- Stage 6 Migration: Locked-down service_role RPC for walk-in check-in
-- Governing spec: docs/v0-build-spec.md Sections 5, 6 & AGENTS.md Rule 4

-- ---------------------------------------------------------------------------
-- public.record_walk_in(...)
--   Independently verifies active org, event/shift ownership, and active shift
--   status (rejects cancelled shifts). Bypasses shift capacity. Safely upserts
--   people (preserving existing id, first_name, last_name, non-null phone,
--   reminders_opt_out, sms_consent, unsubscribe_key_version, and token hash).
--   Updates an existing active RSVP (confirmed/no_show/attended) to attended
--   without duplicating; otherwise inserts a new attended RSVP.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_walk_in(
  p_org_id uuid,
  p_event_id uuid,
  p_shift_id uuid,
  p_person_id uuid,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_person_input jsonb
)
RETURNS TABLE (
  rsvp_id uuid,
  person_id uuid,
  status text,
  was_existing_rsvp boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_event_status text;
  v_shift_status text;
  v_first_name text;
  v_last_name text;
  v_email text;
  v_phone text;
  v_person_id uuid;
  v_existing_rsvp_id uuid;
  v_new_rsvp_id uuid;
BEGIN
  IF p_person_id IS NULL THEN
    RAISE EXCEPTION 'p_person_id is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_unsub_hash IS NULL OR btrim(p_unsub_hash) = '' THEN
    RAISE EXCEPTION 'p_unsub_hash is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_unsub_key_ver IS NULL OR p_unsub_key_ver < 1 THEN
    RAISE EXCEPTION 'p_unsub_key_ver must be a positive integer'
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

  -- Independently verify org exists and is active.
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

  -- Independently verify event belongs to org and is not cancelled.
  SELECT e.status INTO v_event_status
  FROM public.events e
  WHERE e.id = p_event_id
    AND e.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Event not found in organization'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_event_status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot record walk-in on a cancelled event'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Lock shift and independently verify ownership and active status (capacity is bypassed).
  SELECT s.status INTO v_shift_status
  FROM public.shifts s
  WHERE s.id = p_shift_id
    AND s.event_id = p_event_id
    AND s.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shift not found for event'
      USING ERRCODE = 'no_data_found';
  END IF;
  IF v_shift_status <> 'active' THEN
    RAISE EXCEPTION 'Cannot record walk-in on a cancelled shift'
      USING ERRCODE = 'check_violation';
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
  RETURNING public.people.id INTO v_person_id;

  -- Check for an existing active RSVP (confirmed/no_show/attended) on this shift.
  SELECT r.id INTO v_existing_rsvp_id
  FROM public.rsvps r
  WHERE r.shift_id = p_shift_id
    AND r.person_id = v_person_id
    AND r.org_id = p_org_id
    AND r.status <> 'cancelled'
  FOR UPDATE;

  IF FOUND THEN
    UPDATE public.rsvps r
    SET status = 'attended',
        updated_at = now()
    WHERE r.id = v_existing_rsvp_id
      AND r.org_id = p_org_id;

    RETURN QUERY SELECT v_existing_rsvp_id, v_person_id, 'attended'::text, true;
    RETURN;
  END IF;

  INSERT INTO public.rsvps (
    org_id,
    event_id,
    shift_id,
    person_id,
    status
  ) VALUES (
    p_org_id,
    p_event_id,
    p_shift_id,
    v_person_id,
    'attended'
  )
  RETURNING public.rsvps.id INTO v_new_rsvp_id;

  RETURN QUERY SELECT v_new_rsvp_id, v_person_id, 'attended'::text, false;
END;
$$;

REVOKE ALL ON FUNCTION public.record_walk_in(uuid, uuid, uuid, uuid, text, smallint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_walk_in(uuid, uuid, uuid, uuid, text, smallint, jsonb) TO service_role;
