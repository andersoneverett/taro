-- Stage 5 Migration: Locked-down service_role RPCs for Outbox, Reminders & Rate-Limit Pruning
-- Governing spec: docs/v0-build-spec.md Sections 6, 7 & AGENTS.md Rule 4

-- ---------------------------------------------------------------------------
-- 1. prune_expired_rate_limits()
--    Removes rate_limits entries whose sliding window has expired.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prune_expired_rate_limits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_deleted integer := 0;
BEGIN
  DELETE FROM public.rate_limits
  WHERE window_expires_at <= now();

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_expired_rate_limits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_expired_rate_limits() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. claim_outbox_batch(p_batch_size)
--    Atomically claims pending, retryable failed, and expired-lease claimed
--    email_outbox rows with attempt_count < 3 using FOR UPDATE SKIP LOCKED
--    and a 5-minute claim_expires_at lease.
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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100));
BEGIN
  RETURN QUERY
  WITH candidates AS (
    SELECT eo.id
    FROM public.email_outbox eo
    WHERE (
      eo.status = 'pending'
      OR eo.status = 'failed'
      OR (eo.status = 'claimed' AND eo.claim_expires_at <= now())
    )
      AND eo.attempt_count < 3
    ORDER BY eo.created_at ASC, eo.id ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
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

-- ---------------------------------------------------------------------------
-- 3. claim_outbox_row(p_outbox_id)
--    Single-row atomic claim with identical 5-minute lease and < 3 attempt
--    guard for best-effort immediate post-mutation delivery.
-- ---------------------------------------------------------------------------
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
SET search_path = pg_catalog, public
AS $$
BEGIN
  RETURN QUERY
  WITH candidate AS (
    SELECT eo.id
    FROM public.email_outbox eo
    WHERE eo.id = p_outbox_id
      AND (
        eo.status = 'pending'
        OR eo.status = 'failed'
        OR (eo.status = 'claimed' AND eo.claim_expires_at <= now())
      )
      AND eo.attempt_count < 3
    FOR UPDATE SKIP LOCKED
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

-- ---------------------------------------------------------------------------
-- 4. claim_due_reminders(p_batch_size)
--    Claims due 24h (22h–24h15m) and 2h (45m–2h15m) reminders for confirmed
--    RSVPs on active shifts, published events, and active orgs where the
--    person has not opted out of reminders and is not globally suppressed.
--    Phase 1 reclaims failed / expired-lease claimed rows (attempt_count < 3)
--    via FOR UPDATE SKIP LOCKED; Phase 2 inserts fresh rows up to limit.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_reminders(
  p_batch_size integer DEFAULT 200
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  rsvp_id uuid,
  shift_starts_at timestamptz,
  channel text,
  kind text,
  attempt_count smallint,
  claim_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 200), 500));
  v_reclaimed integer := 0;
  v_remaining integer := 0;
  v_now timestamptz := now();
BEGIN
  -- Phase 1: Reclaim retryable failed or expired-lease claimed reminders inside the due window.
  RETURN QUERY
  WITH reclaim_candidates AS (
    SELECT rs.id
    FROM public.reminder_sends rs
    INNER JOIN public.rsvps r
      ON r.id = rs.rsvp_id
     AND r.org_id = rs.org_id
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
     AND s.starts_at = rs.shift_starts_at
    INNER JOIN public.events e
      ON e.id = r.event_id
     AND e.org_id = r.org_id
    INNER JOIN public.orgs o
      ON o.id = r.org_id
    INNER JOIN public.people p
      ON p.id = r.person_id
     AND p.org_id = r.org_id
    WHERE rs.channel = 'email'
      AND (
        rs.status = 'failed'
        OR (rs.status = 'claimed' AND rs.claim_expires_at <= v_now)
      )
      AND rs.attempt_count < 3
      AND r.status = 'confirmed'
      AND s.status = 'active'
      AND e.status = 'published'
      AND o.status = 'active'
      AND p.reminders_opt_out = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.email_suppressions es
        WHERE es.email = lower(p.email)
      )
      AND (
        (
          rs.kind = '24h'
          AND s.starts_at >= v_now + interval '22 hours'
          AND s.starts_at <= v_now + interval '24 hours 15 minutes'
        )
        OR (
          rs.kind = '2h'
          AND s.starts_at >= v_now + interval '45 minutes'
          AND s.starts_at <= v_now + interval '2 hours 15 minutes'
        )
      )
    ORDER BY rs.claimed_at ASC, rs.id ASC
    LIMIT v_limit
    FOR UPDATE OF rs SKIP LOCKED
  )
  UPDATE public.reminder_sends rs
  SET status = 'claimed',
      attempt_count = rs.attempt_count + 1,
      claim_expires_at = v_now + interval '5 minutes',
      claimed_at = v_now
  FROM reclaim_candidates rc
  WHERE rs.id = rc.id
  RETURNING
    rs.id,
    rs.org_id,
    rs.rsvp_id,
    rs.shift_starts_at,
    rs.channel,
    rs.kind,
    rs.attempt_count,
    rs.claim_expires_at;

  GET DIAGNOSTICS v_reclaimed = ROW_COUNT;
  v_remaining := v_limit - v_reclaimed;

  -- Phase 2: Insert fresh reminder claims up to the remaining batch size.
  IF v_remaining > 0 THEN
    RETURN QUERY
    WITH fresh_candidates AS (
      SELECT
        r.org_id,
        r.id AS rsvp_id,
        s.starts_at AS shift_starts_at,
        'email'::text AS channel,
        k.kind
      FROM public.rsvps r
      INNER JOIN public.shifts s
        ON s.id = r.shift_id
       AND s.event_id = r.event_id
       AND s.org_id = r.org_id
      INNER JOIN public.events e
        ON e.id = r.event_id
       AND e.org_id = r.org_id
      INNER JOIN public.orgs o
        ON o.id = r.org_id
      INNER JOIN public.people p
        ON p.id = r.person_id
       AND p.org_id = r.org_id
      CROSS JOIN (VALUES ('24h'::text), ('2h'::text)) AS k(kind)
      WHERE r.status = 'confirmed'
        AND s.status = 'active'
        AND e.status = 'published'
        AND o.status = 'active'
        AND p.reminders_opt_out = false
        AND NOT EXISTS (
          SELECT 1
          FROM public.email_suppressions es
          WHERE es.email = lower(p.email)
        )
        AND (
          (
            k.kind = '24h'
            AND s.starts_at >= v_now + interval '22 hours'
            AND s.starts_at <= v_now + interval '24 hours 15 minutes'
          )
          OR (
            k.kind = '2h'
            AND s.starts_at >= v_now + interval '45 minutes'
            AND s.starts_at <= v_now + interval '2 hours 15 minutes'
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.reminder_sends existing_rs
          WHERE existing_rs.rsvp_id = r.id
            AND existing_rs.shift_starts_at = s.starts_at
            AND existing_rs.channel = 'email'
            AND existing_rs.kind = k.kind
        )
      ORDER BY s.starts_at ASC, r.id ASC, k.kind ASC
      LIMIT v_remaining
    )
    INSERT INTO public.reminder_sends (
      org_id,
      rsvp_id,
      shift_starts_at,
      channel,
      kind,
      status,
      attempt_count,
      claim_expires_at,
      claimed_at
    )
    SELECT
      fc.org_id,
      fc.rsvp_id,
      fc.shift_starts_at,
      fc.channel,
      fc.kind,
      'claimed',
      1,
      v_now + interval '5 minutes',
      v_now
    FROM fresh_candidates fc
    ON CONFLICT ON CONSTRAINT reminder_sends_rsvp_id_shift_starts_at_channel_kind_key DO NOTHING
    RETURNING
      public.reminder_sends.id,
      public.reminder_sends.org_id,
      public.reminder_sends.rsvp_id,
      public.reminder_sends.shift_starts_at,
      public.reminder_sends.channel,
      public.reminder_sends.kind,
      public.reminder_sends.attempt_count,
      public.reminder_sends.claim_expires_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_reminders(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_reminders(integer) TO service_role;
