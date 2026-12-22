-- Batch D Stage D1 Migration: Editable Email Templates, Post-Shift Follow-Ups,
-- Weekly Coordinator Digest, Atomic Frozen Payloads, RLS & Locked-Down RPCs.
-- Governing spec: docs/batch-d-email-templates-and-followups-spec.md (v1.2 Frozen)
-- Guardrails: AGENTS.md Rules 3-4

-- ---------------------------------------------------------------------------
-- 1. public.org_email_templates (sparse overrides for 5 engagement kinds)
-- ---------------------------------------------------------------------------
CREATE TABLE public.org_email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  template_key text NOT NULL CHECK (
    template_key IN (
      'confirm',
      'reminder_24h',
      'reminder_2h',
      'post_shift_thanks',
      'missed_shift_reengage'
    )
  ),
  subject_template text NOT NULL
    CHECK (
      length(trim(subject_template)) BETWEEN 1 AND 160
      AND subject_template !~ E'[\\r\\n]'
    ),
  body_template text NOT NULL
    CHECK (length(trim(body_template)) BETWEEN 1 AND 4000),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, template_key)
);

CREATE TRIGGER trg_org_email_templates_updated_at
  BEFORE UPDATE ON public.org_email_templates
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 2. public.org_private_settings (additive automation columns — default OFF)
-- ---------------------------------------------------------------------------
ALTER TABLE public.org_private_settings
  ADD COLUMN post_shift_followups_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN weekly_digest_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN digest_unsubscribe_key_version smallint NOT NULL DEFAULT 1;

-- ---------------------------------------------------------------------------
-- 3. public.followup_sends (server-only queue & same-day deduplication)
-- ---------------------------------------------------------------------------
CREATE TABLE public.followup_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  rsvp_id uuid NOT NULL,
  person_id uuid NOT NULL,
  event_id uuid NOT NULL,
  shift_local_date date NOT NULL,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  kind text NOT NULL CHECK (kind IN ('post_shift_thanks', 'missed_shift_reengage')),
  status text NOT NULL DEFAULT 'claimed' CHECK (
    status IN ('claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 1,
  claim_expires_at timestamptz NOT NULL,
  rendered_payload jsonb,
  payload_frozen_at timestamptz,
  provider_message_id text,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY (rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  CONSTRAINT followup_sends_dedupe_key UNIQUE (org_id, person_id, event_id, shift_local_date, channel)
);

CREATE INDEX followup_sends_reclaim_idx
  ON public.followup_sends (status, claim_expires_at, claimed_at)
  WHERE status IN ('claimed', 'failed');

-- ---------------------------------------------------------------------------
-- 4. public.weekly_digest_sends (server-only queue & ISO-week deduplication)
-- ---------------------------------------------------------------------------
CREATE TABLE public.weekly_digest_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  iso_week text NOT NULL CHECK (iso_week ~ '^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$'),
  status text NOT NULL DEFAULT 'claimed' CHECK (
    status IN ('claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 1,
  claim_expires_at timestamptz NOT NULL,
  rendered_payload jsonb,
  payload_frozen_at timestamptz,
  provider_message_id text,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  CONSTRAINT weekly_digest_sends_org_week_key UNIQUE (org_id, iso_week)
);

CREATE INDEX weekly_digest_sends_reclaim_idx
  ON public.weekly_digest_sends (status, claim_expires_at, claimed_at)
  WHERE status IN ('claimed', 'failed');

-- ---------------------------------------------------------------------------
-- 5. Existing queue payload freeze columns, reminder batch stability,
--    notification_log_kind_check expansion & shifts_active_ends_idx
-- ---------------------------------------------------------------------------
ALTER TABLE public.email_outbox
  ADD COLUMN rendered_payload jsonb,
  ADD COLUMN payload_frozen_at timestamptz;

ALTER TABLE public.reminder_sends
  ADD COLUMN rendered_payload jsonb,
  ADD COLUMN payload_frozen_at timestamptz,
  ADD COLUMN batch_key text,
  ADD COLUMN batch_position integer;

CREATE INDEX reminder_sends_batch_key_idx
  ON public.reminder_sends (batch_key, batch_position)
  WHERE batch_key IS NOT NULL;

-- Drop WITHOUT IF EXISTS so any constraint-name mismatch fails loudly.
ALTER TABLE public.notification_log
  DROP CONSTRAINT notification_log_kind_check;

ALTER TABLE public.notification_log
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
      'weekly_digest'
    )
  );

CREATE INDEX shifts_active_ends_idx
  ON public.shifts (ends_at)
  WHERE status = 'active';

-- ---------------------------------------------------------------------------
-- 6. RLS & explicit grants
-- ---------------------------------------------------------------------------
ALTER TABLE public.org_email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.followup_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_digest_sends ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.org_email_templates,
  public.followup_sends,
  public.weekly_digest_sends
FROM PUBLIC, anon, authenticated;

GRANT ALL ON
  public.org_email_templates,
  public.followup_sends,
  public.weekly_digest_sends
TO service_role;

GRANT SELECT ON public.org_email_templates TO authenticated;

CREATE POLICY org_email_templates_select_authenticated
  ON public.org_email_templates
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- ---------------------------------------------------------------------------
-- 7. RPC 1: public.upsert_org_email_template
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_org_email_template(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_template_key text,
  p_subject_template text,
  p_body_template text
)
RETURNS public.org_email_templates
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_role text;
  v_org_status text;
  v_row public.org_email_templates;
  v_sha256 text;
BEGIN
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
    RAISE EXCEPTION 'Only an organization admin or platform operator may update email templates'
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
    RAISE EXCEPTION 'org_suspended: Organization is suspended and currently read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.org_email_templates (
    org_id,
    template_key,
    subject_template,
    body_template,
    updated_by
  )
  VALUES (
    p_org_id,
    p_template_key,
    p_subject_template,
    p_body_template,
    p_actor_user_id
  )
  ON CONFLICT (org_id, template_key) DO UPDATE
    SET subject_template = EXCLUDED.subject_template,
        body_template = EXCLUDED.body_template,
        updated_by = EXCLUDED.updated_by,
        updated_at = now()
  RETURNING * INTO v_row;

  v_sha256 := encode(
    pg_catalog.sha256(
      convert_to(
        jsonb_build_object(
          'subject', p_subject_template,
          'body', p_body_template
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  )
  VALUES (
    p_org_id,
    p_actor_user_id,
    'email_template.updated',
    'org_email_templates',
    v_row.id,
    jsonb_build_object(
      'template_key', p_template_key,
      'actor_role', v_actor_role,
      'content_sha256', v_sha256
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_org_email_template(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_org_email_template(uuid, uuid, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. RPC 2: public.reset_org_email_template
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reset_org_email_template(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_template_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_role text;
  v_org_status text;
  v_deleted_id uuid;
BEGIN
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
    RAISE EXCEPTION 'Only an organization admin or platform operator may reset email templates'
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
    RAISE EXCEPTION 'org_suspended: Organization is suspended and currently read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_template_key NOT IN (
    'confirm',
    'reminder_24h',
    'reminder_2h',
    'post_shift_thanks',
    'missed_shift_reengage'
  ) THEN
    RAISE EXCEPTION 'Invalid template_key: %', p_template_key
      USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.org_email_templates t
  WHERE t.org_id = p_org_id
    AND t.template_key = p_template_key
  RETURNING t.id INTO v_deleted_id;

  IF v_deleted_id IS NOT NULL THEN
    INSERT INTO public.audit_log (
      org_id,
      actor_user_id,
      action,
      target_type,
      target_id,
      metadata
    )
    VALUES (
      p_org_id,
      p_actor_user_id,
      'email_template.reset',
      'org_email_templates',
      v_deleted_id,
      jsonb_build_object(
        'template_key', p_template_key,
        'actor_role', v_actor_role
      )
    );
  END IF;

  RETURN jsonb_build_object('reset', v_deleted_id IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION public.reset_org_email_template(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_org_email_template(uuid, uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 9. RPC 3: public.update_org_email_settings
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_org_email_settings(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_post_shift_followups_enabled boolean,
  p_weekly_digest_enabled boolean
)
RETURNS public.org_private_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_role text;
  v_org_status text;
  v_row public.org_private_settings;
BEGIN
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
    RAISE EXCEPTION 'Only an organization admin or platform operator may update email settings'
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
    RAISE EXCEPTION 'org_suspended: Organization is suspended and currently read-only'
      USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.org_private_settings ops
  SET post_shift_followups_enabled = p_post_shift_followups_enabled,
      weekly_digest_enabled = p_weekly_digest_enabled,
      updated_at = now()
  WHERE ops.org_id = p_org_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization private settings not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  )
  VALUES (
    p_org_id,
    p_actor_user_id,
    'org_email_settings.updated',
    'org_private_settings',
    p_org_id,
    jsonb_build_object(
      'actor_role', v_actor_role,
      'post_shift_followups_enabled', p_post_shift_followups_enabled,
      'weekly_digest_enabled', p_weekly_digest_enabled
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_org_email_settings(uuid, uuid, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_org_email_settings(uuid, uuid, boolean, boolean) TO service_role;

-- ---------------------------------------------------------------------------
-- 10. RPC 4: public.disable_org_weekly_digest_by_unsubscribe
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.disable_org_weekly_digest_by_unsubscribe(
  p_org_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_prev_enabled boolean;
BEGIN
  SELECT ops.weekly_digest_enabled
  INTO v_prev_enabled
  FROM public.org_private_settings ops
  WHERE ops.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Organization private settings not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Idempotent; intentionally permitted even when org is suspended.
  UPDATE public.org_private_settings ops
  SET weekly_digest_enabled = false,
      updated_at = now()
  WHERE ops.org_id = p_org_id;

  INSERT INTO public.audit_log (
    org_id,
    actor_user_id,
    action,
    target_type,
    target_id,
    metadata
  )
  VALUES (
    p_org_id,
    NULL,
    'org_email_settings.digest_unsubscribed',
    'org_private_settings',
    p_org_id,
    jsonb_build_object('was_enabled', v_prev_enabled)
  );

  RETURN jsonb_build_object(
    'disabled', true,
    'was_enabled', v_prev_enabled
  );
END;
$$;

REVOKE ALL ON FUNCTION public.disable_org_weekly_digest_by_unsubscribe(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.disable_org_weekly_digest_by_unsubscribe(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 11. RPC 5: public.prune_expired_email_payloads
--     Scrubs rendered_payload PII on sent rows past 25h (outside Resend's 24h
--     idempotency window) while retaining lightweight dedupe skeleton rows.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prune_expired_email_payloads()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_cutoff timestamptz := now() - interval '25 hours';
  v_count integer := 0;
  v_total integer := 0;
BEGIN
  UPDATE public.email_outbox eo
  SET rendered_payload = NULL
  WHERE eo.status = 'sent'
    AND eo.rendered_payload IS NOT NULL
    AND eo.sent_at <= v_cutoff;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_total := v_total + v_count;

  UPDATE public.reminder_sends rs
  SET rendered_payload = NULL
  WHERE rs.status = 'sent'
    AND rs.rendered_payload IS NOT NULL
    AND rs.sent_at <= v_cutoff;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_total := v_total + v_count;

  UPDATE public.followup_sends fs
  SET rendered_payload = NULL
  WHERE fs.status = 'sent'
    AND fs.rendered_payload IS NOT NULL
    AND fs.sent_at <= v_cutoff;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_total := v_total + v_count;

  UPDATE public.weekly_digest_sends wds
  SET rendered_payload = NULL
  WHERE wds.status = 'sent'
    AND wds.rendered_payload IS NOT NULL
    AND wds.sent_at <= v_cutoff;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_total := v_total + v_count;

  RETURN v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_expired_email_payloads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_expired_email_payloads() TO service_role;

-- ---------------------------------------------------------------------------
-- 12. RPC 6: public.claim_due_followups(p_batch_size)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_followups(
  p_batch_size integer DEFAULT 25
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  rsvp_id uuid,
  person_id uuid,
  event_id uuid,
  shift_local_date date,
  kind text,
  attempt_count smallint,
  claim_expires_at timestamptz,
  rendered_payload jsonb,
  payload_frozen_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100));
  v_now timestamptz := now();
  v_reclaimed integer := 0;
  v_remaining integer := 0;
BEGIN
  -- Phase 1a: Unsent exit path — delete never-frozen rows whose RSVP reverted
  -- to confirmed or whose shift/event is no longer active/published.
  WITH deletable AS (
    SELECT fs.id
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r
      ON r.id = fs.rsvp_id
     AND r.org_id = fs.org_id
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    INNER JOIN public.events e
      ON e.id = r.event_id
     AND e.org_id = r.org_id
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND fs.payload_frozen_at IS NULL
      AND (
        r.status = 'confirmed'
        OR s.status <> 'active'
        OR e.status <> 'published'
      )
    FOR UPDATE OF fs SKIP LOCKED
  )
  DELETE FROM public.followup_sends fs
  USING deletable d
  WHERE fs.id = d.id;

  -- Phase 1b: Terminal stale cleanup — cancelled RSVP, opted out, suppressed,
  -- or past the 72h post-shift cutoff.
  WITH stale AS (
    SELECT fs.id
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r
      ON r.id = fs.rsvp_id
     AND r.org_id = fs.org_id
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    INNER JOIN public.people p
      ON p.id = fs.person_id
     AND p.org_id = fs.org_id
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND (
        r.status = 'cancelled'
        OR p.reminders_opt_out = true
        OR EXISTS (
          SELECT 1
          FROM public.email_suppressions es
          WHERE es.email = lower(p.email)
        )
        OR s.ends_at < v_now - interval '72 hours'
      )
    FOR UPDATE OF fs SKIP LOCKED
  )
  UPDATE public.followup_sends fs
  SET status = 'failed',
      attempt_count = 3,
      last_error = 'ineligible_at_reclaim'
  FROM stale st
  WHERE fs.id = st.id;

  -- Phase 1c: 24h idempotency cutoff — frozen rows past 23h become unknown.
  WITH expired_frozen AS (
    SELECT fs.id
    FROM public.followup_sends fs
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND fs.payload_frozen_at IS NOT NULL
      AND fs.payload_frozen_at < v_now - interval '23 hours'
    FOR UPDATE OF fs SKIP LOCKED
  )
  UPDATE public.followup_sends fs
  SET status = 'unknown',
      last_error = 'idempotency_window_expired'
  FROM expired_frozen ef
  WHERE fs.id = ef.id;

  -- Phase 1d: Reclaim eligible failed or expired-lease rows (< 3 attempts).
  RETURN QUERY
  WITH reclaim_candidates AS (
    SELECT
      fs.id,
      r.status AS rsvp_status
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r
      ON r.id = fs.rsvp_id
     AND r.org_id = fs.org_id
    INNER JOIN public.shifts s
      ON s.id = r.shift_id
     AND s.event_id = r.event_id
     AND s.org_id = r.org_id
    INNER JOIN public.events e
      ON e.id = r.event_id
     AND e.org_id = r.org_id
    INNER JOIN public.orgs o
      ON o.id = fs.org_id
    INNER JOIN public.org_private_settings ops
      ON ops.org_id = fs.org_id
    INNER JOIN public.people p
      ON p.id = fs.person_id
     AND p.org_id = fs.org_id
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND (fs.payload_frozen_at IS NULL OR fs.payload_frozen_at >= v_now - interval '23 hours')
      AND o.status = 'active'
      AND ops.post_shift_followups_enabled = true
      AND e.status = 'published'
      AND s.status = 'active'
      AND s.ends_at <= v_now - interval '1 hour'
      AND s.ends_at >= v_now - interval '72 hours'
      AND r.status IN ('attended', 'no_show')
      AND r.updated_at <= v_now - interval '30 minutes'
      AND p.reminders_opt_out = false
      AND NOT EXISTS (
        SELECT 1
        FROM public.email_suppressions es
        WHERE es.email = lower(p.email)
      )
      AND (
        fs.payload_frozen_at IS NOT NULL
        OR r.status = 'attended'
        OR NOT EXISTS (
          SELECT 1
          FROM public.rsvps r2
          INNER JOIN public.shifts s2
            ON s2.id = r2.shift_id
           AND s2.event_id = r2.event_id
           AND s2.org_id = r2.org_id
          WHERE r2.org_id = r.org_id
            AND r2.person_id = r.person_id
            AND r2.event_id = r.event_id
            AND r2.id <> r.id
            AND r2.status <> 'cancelled'
            AND s2.status = 'active'
            AND (s2.starts_at AT TIME ZONE o.timezone)::date = fs.shift_local_date
            AND (
              r2.status = 'attended'
              OR r2.status = 'confirmed'
              OR s2.ends_at > v_now - interval '1 hour'
              OR r2.updated_at > v_now - interval '30 minutes'
            )
        )
      )
    ORDER BY fs.claimed_at ASC, fs.id ASC
    LIMIT v_limit
    FOR UPDATE OF fs SKIP LOCKED
  )
  UPDATE public.followup_sends fs
  SET status = 'claimed',
      attempt_count = fs.attempt_count + 1,
      claim_expires_at = v_now + interval '5 minutes',
      claimed_at = v_now,
      kind = CASE
        WHEN fs.payload_frozen_at IS NULL THEN
          CASE
            WHEN rc.rsvp_status = 'attended' THEN 'post_shift_thanks'
            ELSE 'missed_shift_reengage'
          END
        ELSE fs.kind
      END
  FROM reclaim_candidates rc
  WHERE fs.id = rc.id
  RETURNING
    fs.id,
    fs.org_id,
    fs.rsvp_id,
    fs.person_id,
    fs.event_id,
    fs.shift_local_date,
    fs.kind,
    fs.attempt_count,
    fs.claim_expires_at,
    fs.rendered_payload,
    fs.payload_frozen_at;

  GET DIAGNOSTICS v_reclaimed = ROW_COUNT;
  v_remaining := v_limit - v_reclaimed;

  -- Phase 2: Fresh insert with same-day deduplication (attended wins)
  -- and global oldest-shift-first ordering before LIMIT.
  IF v_remaining > 0 THEN
    RETURN QUERY
    WITH deduped_candidates AS (
      SELECT DISTINCT ON (
        r.org_id,
        r.person_id,
        r.event_id,
        (s.starts_at AT TIME ZONE o.timezone)::date
      )
        r.org_id,
        r.id AS rsvp_id,
        r.person_id,
        r.event_id,
        (s.starts_at AT TIME ZONE o.timezone)::date AS shift_local_date,
        CASE
          WHEN r.status = 'attended' THEN 'post_shift_thanks'::text
          ELSE 'missed_shift_reengage'::text
        END AS kind,
        s.ends_at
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
      INNER JOIN public.org_private_settings ops
        ON ops.org_id = r.org_id
      INNER JOIN public.people p
        ON p.id = r.person_id
       AND p.org_id = r.org_id
      WHERE o.status = 'active'
        AND ops.post_shift_followups_enabled = true
        AND e.status = 'published'
        AND s.status = 'active'
        AND s.ends_at <= v_now - interval '1 hour'
        AND s.ends_at >= v_now - interval '72 hours'
        AND r.status IN ('attended', 'no_show')
        AND r.updated_at <= v_now - interval '30 minutes'
        AND p.reminders_opt_out = false
        AND NOT EXISTS (
          SELECT 1
          FROM public.email_suppressions es
          WHERE es.email = lower(p.email)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.followup_sends existing_fs
          WHERE existing_fs.org_id = r.org_id
            AND existing_fs.person_id = r.person_id
            AND existing_fs.event_id = r.event_id
            AND existing_fs.shift_local_date = (s.starts_at AT TIME ZONE o.timezone)::date
            AND existing_fs.channel = 'email'
        )
        AND (
          r.status = 'attended'
          OR NOT EXISTS (
            SELECT 1
            FROM public.rsvps r2
            INNER JOIN public.shifts s2
              ON s2.id = r2.shift_id
             AND s2.event_id = r2.event_id
             AND s2.org_id = r2.org_id
            WHERE r2.org_id = r.org_id
              AND r2.person_id = r.person_id
              AND r2.event_id = r.event_id
              AND r2.id <> r.id
              AND r2.status <> 'cancelled'
              AND s2.status = 'active'
              AND (s2.starts_at AT TIME ZONE o.timezone)::date = (s.starts_at AT TIME ZONE o.timezone)::date
              AND (
                r2.status = 'attended'
                OR r2.status = 'confirmed'
                OR s2.ends_at > v_now - interval '1 hour'
                OR r2.updated_at > v_now - interval '30 minutes'
              )
          )
        )
      ORDER BY
        r.org_id,
        r.person_id,
        r.event_id,
        (s.starts_at AT TIME ZONE o.timezone)::date,
        CASE WHEN r.status = 'attended' THEN 0 ELSE 1 END,
        s.ends_at ASC,
        r.id ASC
    ),
    fresh_candidates AS (
      SELECT *
      FROM deduped_candidates dc
      ORDER BY dc.ends_at ASC, dc.rsvp_id ASC
      LIMIT v_remaining
    )
    INSERT INTO public.followup_sends AS fs (
      org_id,
      rsvp_id,
      person_id,
      event_id,
      shift_local_date,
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
      fc.person_id,
      fc.event_id,
      fc.shift_local_date,
      'email',
      fc.kind,
      'claimed',
      1,
      v_now + interval '5 minutes',
      v_now
    FROM fresh_candidates fc
    ON CONFLICT ON CONSTRAINT followup_sends_dedupe_key DO NOTHING
    RETURNING
      fs.id,
      fs.org_id,
      fs.rsvp_id,
      fs.person_id,
      fs.event_id,
      fs.shift_local_date,
      fs.kind,
      fs.attempt_count,
      fs.claim_expires_at,
      fs.rendered_payload,
      fs.payload_frozen_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_followups(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_followups(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 13. RPC 7: public.claim_due_weekly_digests(p_batch_size)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_due_weekly_digests(
  p_batch_size integer DEFAULT 25
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  iso_week text,
  attempt_count smallint,
  claim_expires_at timestamptz,
  rendered_payload jsonb,
  payload_frozen_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100));
  v_now timestamptz := now();
  v_reclaimed integer := 0;
  v_remaining integer := 0;
BEGIN
  -- Phase 1a: Prior-week stale cleanup.
  WITH prior_week_stale AS (
    SELECT wds.id
    FROM public.weekly_digest_sends wds
    INNER JOIN public.orgs o
      ON o.id = wds.org_id
    WHERE (
      wds.status = 'failed'
      OR (wds.status = 'claimed' AND wds.claim_expires_at <= v_now)
    )
      AND wds.attempt_count < 3
      AND wds.iso_week <> to_char(v_now AT TIME ZONE o.timezone, 'IYYY-"W"IW')
    FOR UPDATE OF wds SKIP LOCKED
  )
  UPDATE public.weekly_digest_sends wds
  SET status = 'failed',
      attempt_count = 3,
      last_error = 'iso_week_expired'
  FROM prior_week_stale pws
  WHERE wds.id = pws.id;

  -- Phase 1b: 24h idempotency cutoff — frozen rows past 23h become unknown.
  WITH expired_frozen AS (
    SELECT wds.id
    FROM public.weekly_digest_sends wds
    WHERE (
      wds.status = 'failed'
      OR (wds.status = 'claimed' AND wds.claim_expires_at <= v_now)
    )
      AND wds.attempt_count < 3
      AND wds.payload_frozen_at IS NOT NULL
      AND wds.payload_frozen_at < v_now - interval '23 hours'
    FOR UPDATE OF wds SKIP LOCKED
  )
  UPDATE public.weekly_digest_sends wds
  SET status = 'unknown',
      last_error = 'idempotency_window_expired'
  FROM expired_frozen ef
  WHERE wds.id = ef.id;

  -- Phase 1c: Reclaim eligible current-week failed / expired-lease rows.
  RETURN QUERY
  WITH reclaim_candidates AS (
    SELECT wds.id
    FROM public.weekly_digest_sends wds
    INNER JOIN public.orgs o
      ON o.id = wds.org_id
    INNER JOIN public.org_private_settings ops
      ON ops.org_id = o.id
    WHERE (
      wds.status = 'failed'
      OR (wds.status = 'claimed' AND wds.claim_expires_at <= v_now)
    )
      AND wds.attempt_count < 3
      AND (wds.payload_frozen_at IS NULL OR wds.payload_frozen_at >= v_now - interval '23 hours')
      AND wds.iso_week = to_char(v_now AT TIME ZONE o.timezone, 'IYYY-"W"IW')
      AND o.status = 'active'
      AND ops.weekly_digest_enabled = true
      AND length(trim(ops.contact_email)) > 0
      AND NOT EXISTS (
        SELECT 1
        FROM public.email_suppressions es
        WHERE es.email = lower(trim(ops.contact_email))
      )
      AND (
        EXTRACT(ISODOW FROM (v_now AT TIME ZONE o.timezone))::smallint > 1
        OR (
          EXTRACT(ISODOW FROM (v_now AT TIME ZONE o.timezone))::smallint = 1
          AND EXTRACT(HOUR FROM (v_now AT TIME ZONE o.timezone))::smallint >= 8
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.win_plan_settings w
        WHERE w.org_id = o.id
          AND (v_now AT TIME ZONE o.timezone)::date > w.election_date + 7
      )
    ORDER BY wds.claimed_at ASC, wds.id ASC
    LIMIT v_limit
    FOR UPDATE OF wds SKIP LOCKED
  )
  UPDATE public.weekly_digest_sends wds
  SET status = 'claimed',
      attempt_count = wds.attempt_count + 1,
      claim_expires_at = v_now + interval '5 minutes',
      claimed_at = v_now
  FROM reclaim_candidates rc
  WHERE wds.id = rc.id
  RETURNING
    wds.id,
    wds.org_id,
    wds.iso_week,
    wds.attempt_count,
    wds.claim_expires_at,
    wds.rendered_payload,
    wds.payload_frozen_at;

  GET DIAGNOSTICS v_reclaimed = ROW_COUNT;
  v_remaining := v_limit - v_reclaimed;

  -- Phase 2: Fresh insert for due orgs excluding existing (org_id, iso_week) before LIMIT.
  IF v_remaining > 0 THEN
    RETURN QUERY
    WITH fresh_candidates AS (
      SELECT
        o.id AS org_id,
        to_char(v_now AT TIME ZONE o.timezone, 'IYYY-"W"IW') AS iso_week
      FROM public.orgs o
      INNER JOIN public.org_private_settings ops
        ON ops.org_id = o.id
      WHERE o.status = 'active'
        AND ops.weekly_digest_enabled = true
        AND length(trim(ops.contact_email)) > 0
        AND NOT EXISTS (
          SELECT 1
          FROM public.email_suppressions es
          WHERE es.email = lower(trim(ops.contact_email))
        )
        AND (
          EXTRACT(ISODOW FROM (v_now AT TIME ZONE o.timezone))::smallint > 1
          OR (
            EXTRACT(ISODOW FROM (v_now AT TIME ZONE o.timezone))::smallint = 1
            AND EXTRACT(HOUR FROM (v_now AT TIME ZONE o.timezone))::smallint >= 8
          )
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.win_plan_settings w
          WHERE w.org_id = o.id
            AND (v_now AT TIME ZONE o.timezone)::date > w.election_date + 7
        )
        AND NOT EXISTS (
          SELECT 1
          FROM public.weekly_digest_sends existing_wds
          WHERE existing_wds.org_id = o.id
            AND existing_wds.iso_week = to_char(v_now AT TIME ZONE o.timezone, 'IYYY-"W"IW')
        )
      ORDER BY o.created_at ASC, o.id ASC
      LIMIT v_remaining
    )
    INSERT INTO public.weekly_digest_sends AS wds (
      org_id,
      iso_week,
      status,
      attempt_count,
      claim_expires_at,
      claimed_at
    )
    SELECT
      fc.org_id,
      fc.iso_week,
      'claimed',
      1,
      v_now + interval '5 minutes',
      v_now
    FROM fresh_candidates fc
    ON CONFLICT ON CONSTRAINT weekly_digest_sends_org_week_key DO NOTHING
    RETURNING
      wds.id,
      wds.org_id,
      wds.iso_week,
      wds.attempt_count,
      wds.claim_expires_at,
      wds.rendered_payload,
      wds.payload_frozen_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_weekly_digests(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_weekly_digests(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 14. RPC 8: public.get_weekly_digest_stats(p_org_id)
--     Reuses Batch A get_win_plan_aggregates(p_org_id, NULL) directly in SQL
--     so captain_candidates is always [] (zero volunteer PII).
-- ---------------------------------------------------------------------------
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
  v_today date;
  v_wp_configured boolean := false;
  v_wp_settings jsonb := NULL;
  v_last_7d jsonb;
  v_upcoming_7d jsonb;
BEGIN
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

  RETURN jsonb_build_object(
    'aggregates', v_agg,
    'win_plan_configured', v_wp_configured,
    'win_plan_settings', v_wp_settings,
    'last_7d_field_log', v_last_7d,
    'upcoming_7d', v_upcoming_7d
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_weekly_digest_stats(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_weekly_digest_stats(uuid) TO service_role;
