-- Batch C3a Stage C3a-1: CSV People Import, Admin Dedupe/Merge, Broadcast Email & /me Self-Service
-- Governing spec: docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md (v1.1 Frozen)
-- Guardrails: AGENTS.md Rules 3-4

-- ---------------------------------------------------------------------------
-- 1. Additions to existing tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.people
  ADD COLUMN broadcast_opt_out boolean NOT NULL DEFAULT false,
  ADD COLUMN broadcast_opt_out_at timestamptz,
  ADD CONSTRAINT people_broadcast_opt_out_ts_check CHECK (
    (broadcast_opt_out = false AND broadcast_opt_out_at IS NULL)
    OR (broadcast_opt_out = true AND broadcast_opt_out_at IS NOT NULL)
  );

ALTER TABLE public.org_private_settings
  ADD COLUMN mailing_address text CHECK (mailing_address IS NULL OR char_length(trim(mailing_address)) <= 300),
  ADD COLUMN paid_for_by text CHECK (paid_for_by IS NULL OR char_length(trim(paid_for_by)) <= 200);

CREATE INDEX people_org_lower_last_name_idx
  ON public.people (org_id, lower(last_name), lower(first_name));

CREATE INDEX people_org_phone_idx
  ON public.people (org_id, phone)
  WHERE phone IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Five new public tables (33 -> 38 total)
--    All tables ENABLE + FORCE ROW LEVEL SECURITY, revoke PUBLIC/anon/authenticated,
--    grant ALL to service_role, and use composite (id, org_id) FKs.
-- ---------------------------------------------------------------------------

-- 2.1 public.person_unsubscribe_aliases (server-only)
CREATE TABLE public.person_unsubscribe_aliases (
  unsubscribe_token_hash text PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  key_version smallint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX person_unsubscribe_aliases_org_person_idx
  ON public.person_unsubscribe_aliases (org_id, person_id);

ALTER TABLE public.person_unsubscribe_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_unsubscribe_aliases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_unsubscribe_aliases FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.person_unsubscribe_aliases TO service_role;

-- 2.2 public.person_referral_aliases (server-only)
CREATE TABLE public.person_referral_aliases (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  referral_code text NOT NULL CHECK (referral_code ~ '^[a-z0-9]{8,24}$'),
  person_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, referral_code),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX person_referral_aliases_org_person_idx
  ON public.person_referral_aliases (org_id, person_id);

ALTER TABLE public.person_referral_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_referral_aliases FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_referral_aliases FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.person_referral_aliases TO service_role;

-- 2.3 public.people_imports (org-staff SELECT via RLS)
CREATE TABLE public.people_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 120 AND filename !~ E'[\\r\\n/\\\\]'),
  conflict_mode text NOT NULL CHECK (conflict_mode IN ('merge_fill_blanks', 'merge_overwrite_profile', 'skip_existing')),
  default_source_code text CHECK (default_source_code IS NULL OR char_length(default_source_code) <= 64),
  applied_tag_ids uuid[] NOT NULL DEFAULT '{}',
  total_rows integer NOT NULL CHECK (total_rows >= 0 AND total_rows <= 2000),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  merged_count integer NOT NULL DEFAULT 0 CHECK (merged_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  -- Strictly capped at 100 entries; each entry { "row": int, "field": text, "code": enum } — ZERO raw cell values or SQLERRM
  row_errors jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(row_errors) = 'array' AND jsonb_array_length(row_errors) <= 100
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX people_imports_org_created_idx
  ON public.people_imports (org_id, created_at DESC);

ALTER TABLE public.people_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.people_imports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.people_imports FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.people_imports TO service_role;
GRANT SELECT ON public.people_imports TO authenticated;

CREATE POLICY people_imports_select_authenticated
  ON public.people_imports
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

-- 2.4 public.broadcast_emails (financial-aware SELECT checking BOTH stored flag AND live saved_segments)
CREATE TABLE public.broadcast_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  queued_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  subject text NOT NULL CHECK (
    char_length(trim(subject)) BETWEEN 1 AND 200
    AND subject !~ E'[\\r\\n]'
  ),
  preview_text text CHECK (
    preview_text IS NULL
    OR (char_length(preview_text) <= 200 AND preview_text !~ E'[\\r\\n]')
  ),
  body_markdown text NOT NULL CHECK (char_length(trim(body_markdown)) BETWEEN 1 AND 20000),
  cta_label text CHECK (cta_label IS NULL OR char_length(trim(cta_label)) BETWEEN 1 AND 80),
  cta_url text CHECK (cta_url IS NULL OR cta_url ~ '^https://[^[:space:]/$.?#][^[:space:]]*$'),
  audience_type text NOT NULL CHECK (audience_type IN ('segment', 'event_attendees')),
  segment_id uuid,
  event_id uuid,
  event_rsvp_scope text CHECK (
    (audience_type = 'event_attendees' AND event_rsvp_scope IN ('confirmed', 'attended', 'all_active'))
    OR (audience_type = 'segment' AND event_rsvp_scope IS NULL)
  ),
  -- Derived strictly in SQL from saved_segments; never client-supplied
  requires_financial_access boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'sending', 'sent', 'cancelled')),
  recipient_snapshot_count integer NOT NULL DEFAULT 0 CHECK (recipient_snapshot_count >= 0),
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  suppressed_count integer NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
  unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0),
  bounced_count integer NOT NULL DEFAULT 0 CHECK (bounced_count >= 0),
  complained_count integer NOT NULL DEFAULT 0 CHECK (complained_count >= 0),
  queued_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  FOREIGN KEY (segment_id, org_id) REFERENCES public.saved_segments(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE RESTRICT,
  CHECK (
    (audience_type = 'segment' AND segment_id IS NOT NULL AND event_id IS NULL)
    OR (audience_type = 'event_attendees' AND event_id IS NOT NULL AND segment_id IS NULL)
  ),
  CHECK ((cta_label IS NULL) = (cta_url IS NULL))
);

CREATE INDEX broadcast_emails_org_status_idx
  ON public.broadcast_emails (org_id, status, created_at DESC);

CREATE TRIGGER trg_broadcast_emails_updated_at
  BEFORE UPDATE ON public.broadcast_emails
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.broadcast_emails ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broadcast_emails FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.broadcast_emails FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.broadcast_emails TO service_role;
GRANT SELECT ON public.broadcast_emails TO authenticated;

-- Fail-closed financial-aware RLS: uses positive EXISTS so a hidden financial segment never leaks
CREATE POLICY broadcast_emails_select_authenticated
  ON public.broadcast_emails
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (
      private.user_org_role(org_id) = 'organizer'
      AND requires_financial_access = false
      AND (
        audience_type <> 'segment'
        OR EXISTS (
          SELECT 1
          FROM public.saved_segments ss
          WHERE ss.id = broadcast_emails.segment_id
            AND ss.org_id = broadcast_emails.org_id
            AND ss.requires_financial_access = false
            AND coalesce(ss.filter_spec ->> 'activity_type', '') <> 'donation_pledge'
        )
      )
    )
  );

-- 2.5 public.broadcast_sends (server-only)
CREATE TABLE public.broadcast_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  broadcast_id uuid NOT NULL,
  person_id uuid,
  -- Per-broadcast salted SHA-256: encode(pg_catalog.sha256(convert_to(org_id || ':' || broadcast_id || ':' || lower(trim(email)), 'UTF8')), 'hex')
  recipient_email_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'sent', 'failed', 'suppressed', 'cancelled', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_expires_at timestamptz,
  sent_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  payload_frozen_at timestamptz,
  rendered_payload jsonb, -- scrubbed to NULL 25h after terminal state via prune_expired_email_payloads()
  provider_message_id text,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (broadcast_id, org_id) REFERENCES public.broadcast_emails(id, org_id) ON DELETE CASCADE,
  -- Column-scoped ON DELETE SET NULL (person_id) preserves NOT NULL org_id
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (person_id),
  UNIQUE (broadcast_id, recipient_email_hash)
);

CREATE INDEX broadcast_sends_drain_idx
  ON public.broadcast_sends (status, next_attempt_at ASC, claim_expires_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE UNIQUE INDEX broadcast_sends_provider_msg_uidx
  ON public.broadcast_sends (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX broadcast_sends_scrub_idx
  ON public.broadcast_sends (updated_at)
  WHERE rendered_payload IS NOT NULL AND status IN ('sent', 'failed', 'suppressed', 'cancelled', 'unknown');

CREATE TRIGGER trg_broadcast_sends_updated_at
  BEFORE UPDATE ON public.broadcast_sends
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.broadcast_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broadcast_sends FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.broadcast_sends FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.broadcast_sends TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Private helper for C3a auth checks (service_role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.require_c3a_org_staff(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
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

  RETURN v_role;
END;
$$;

REVOKE ALL ON FUNCTION private.require_c3a_org_staff(uuid, uuid, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.require_c3a_org_staff(uuid, uuid, text, boolean, boolean)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Update 2 existing RPCs (exact preserved signatures)
-- ---------------------------------------------------------------------------

-- 4.1 public.prune_expired_email_payloads()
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

  UPDATE public.broadcast_sends bs
  SET rendered_payload = NULL
  WHERE bs.status IN ('sent', 'failed', 'suppressed', 'cancelled', 'unknown')
    AND bs.rendered_payload IS NOT NULL
    AND bs.updated_at <= v_cutoff;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_total := v_total + v_count;

  RETURN v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_expired_email_payloads() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_expired_email_payloads() TO service_role;

-- 4.2 public.create_or_update_rsvp(...) — adds fallback to public.person_referral_aliases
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

  -- Silently sanitize/truncate/null attribution inputs — never fail a public RSVP.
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

  -- Resolve referral_code strictly inside p_org_id; fall back to person_referral_aliases
  -- so merged secondary referral codes continue to attribute to the surviving primary person.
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

  -- Safe people upsert: attribution written STRICTLY on new INSERT (never on conflict).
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

  -- Guard against self-referral race if a concurrent insert resolved to v_person_id.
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

-- ---------------------------------------------------------------------------
-- 5. Fourteen new SECURITY DEFINER RPCs (63 -> 77 total)
-- ---------------------------------------------------------------------------

-- 5.1 RPC 1: public.import_people_batch
CREATE OR REPLACE FUNCTION public.import_people_batch(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_idempotency_key text,
  p_filename text,
  p_conflict_mode text,
  p_default_source_code text DEFAULT NULL,
  p_applied_tag_ids uuid[] DEFAULT '{}'::uuid[],
  p_rows jsonb DEFAULT '[]'::jsonb
)
RETURNS public.people_imports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_tz text;
  v_org_today date;
  v_can_financial boolean;
  v_existing_import public.people_imports;
  v_import_row public.people_imports;
  v_idempotency_key text;
  v_filename text;
  v_default_source_code text;
  v_applied_tag_ids uuid[] := '{}'::uuid[];
  v_valid_tag_count integer := 0;
  v_total_rows integer := 0;
  v_created_count integer := 0;
  v_merged_count integer := 0;
  v_skipped_count integer := 0;
  v_error_count integer := 0;
  v_row_errors jsonb := '[]'::jsonb;
  v_idx integer;
  v_row jsonb;
  v_email text;
  v_first_name text;
  v_last_name text;
  v_phone text;
  v_ward_precinct text;
  v_preferred_language text;
  v_preferred_contact_method text;
  v_source_code text;
  v_notes text;
  v_ext_system text;
  v_ext_id text;
  v_skills text[];
  v_availability text[];
  v_interests text[];
  v_dnc boolean;
  v_dnc_call boolean;
  v_rem_opt_out boolean;
  v_bcast_opt_out boolean;
  v_person_uuid uuid;
  v_unsub_hash text;
  v_unsub_key_ver smallint;
  v_email_match uuid;
  v_ext_match uuid;
  v_target_person_id uuid;
  v_target public.people;
  v_existing_ext_id text;
  v_union_tag_count integer;
  v_merged_notes text;
  v_new_phone text;
  v_err_field text;
  v_err_code text;
  v_raw_bool text;
  v_raw_arr text[];
BEGIN
  IF p_conflict_mode IS NULL OR p_conflict_mode NOT IN ('merge_fill_blanks', 'merge_overwrite_profile', 'skip_existing') THEN
    RAISE EXCEPTION 'Invalid conflict_mode' USING ERRCODE = '22023';
  END IF;

  PERFORM private.require_c3a_org_staff(
    p_org_id,
    p_actor_user_id,
    p_actor_aal,
    true,
    p_conflict_mode = 'merge_overwrite_profile'
  );

  v_idempotency_key := btrim(coalesce(p_idempotency_key, ''));
  IF char_length(v_idempotency_key) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Invalid idempotency_key' USING ERRCODE = '22023';
  END IF;

  v_filename := coalesce(p_filename, '');
  IF char_length(v_filename) NOT BETWEEN 1 AND 120 OR v_filename ~ E'[\\r\\n/\\\\]' THEN
    RAISE EXCEPTION 'Invalid filename' USING ERRCODE = '22023';
  END IF;

  v_default_source_code := nullif(btrim(regexp_replace(coalesce(p_default_source_code, ''), '[[:cntrl:]]', '', 'g')), '');
  IF v_default_source_code IS NOT NULL AND char_length(v_default_source_code) > 64 THEN
    RAISE EXCEPTION 'default_source_code must be <= 64 chars' USING ERRCODE = '22023';
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'p_rows must be a JSON array' USING ERRCODE = '22023';
  END IF;

  v_total_rows := jsonb_array_length(p_rows);
  IF v_total_rows > 2000 THEN
    RAISE EXCEPTION 'Import exceeds 2000-row limit' USING ERRCODE = '22023';
  END IF;

  IF p_applied_tag_ids IS NOT NULL AND cardinality(p_applied_tag_ids) > 0 THEN
    SELECT coalesce(array_agg(DISTINCT t_id ORDER BY t_id), '{}'::uuid[])
    INTO v_applied_tag_ids
    FROM unnest(p_applied_tag_ids) AS t_id
    WHERE t_id IS NOT NULL;

    IF cardinality(v_applied_tag_ids) > 20 THEN
      RAISE EXCEPTION 'At most 20 tags may be applied per import' USING ERRCODE = '22023';
    END IF;

    SELECT count(*)::int INTO v_valid_tag_count
    FROM public.supporter_tags st
    WHERE st.org_id = p_org_id
      AND st.id = ANY(v_applied_tag_ids);

    IF v_valid_tag_count <> cardinality(v_applied_tag_ids) THEN
      RAISE EXCEPTION 'One or more applied_tag_ids do not exist in this organization' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  -- Serialize concurrent imports for the same org
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('people_import:' || p_org_id::text, 0)
  );

  -- Idempotency check
  SELECT * INTO v_existing_import
  FROM public.people_imports pi
  WHERE pi.org_id = p_org_id
    AND pi.idempotency_key = v_idempotency_key;

  IF FOUND THEN
    RETURN v_existing_import;
  END IF;

  SELECT o.timezone INTO v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;
  v_org_today := (now() AT TIME ZONE v_org_tz)::date;

  v_can_financial := coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  );

  FOR v_idx IN 0 .. (v_total_rows - 1)
  LOOP
    v_row := p_rows -> v_idx;
    v_err_field := 'row';
    v_err_code := NULL;

    -- Per-row savepoint isolation: one bad row never rolls back valid rows
    BEGIN
      IF jsonb_typeof(v_row) <> 'object' THEN
        v_err_field := 'row';
        v_err_code := 'constraint_violation';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;

      -- Email (required on every row)
      v_email := lower(btrim(coalesce(v_row ->> 'email', '')));
      IF v_email = ''
         OR char_length(v_email) > 320
         OR v_email ~ '[[:cntrl:]]'
         OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
        v_err_field := 'email';
        v_err_code := 'invalid_email';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;

      -- Optional E.164 phone
      v_phone := nullif(btrim(coalesce(v_row ->> 'phone', '')), '');
      IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
        v_err_field := 'phone';
        v_err_code := 'invalid_phone';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;

      -- Text fields (strip control chars except newline on notes)
      v_first_name := nullif(left(btrim(regexp_replace(coalesce(v_row ->> 'first_name', ''), '[[:cntrl:]]', '', 'g')), 120), '');
      v_last_name := nullif(left(btrim(regexp_replace(coalesce(v_row ->> 'last_name', ''), '[[:cntrl:]]', '', 'g')), 120), '');
      v_ward_precinct := nullif(left(btrim(regexp_replace(coalesce(v_row ->> 'ward_precinct', ''), '[[:cntrl:]]', '', 'g')), 64), '');
      v_preferred_language := nullif(left(btrim(regexp_replace(coalesce(v_row ->> 'preferred_language', ''), '[[:cntrl:]]', '', 'g')), 32), '');
      v_source_code := nullif(left(btrim(regexp_replace(coalesce(v_row ->> 'source_code', ''), '[[:cntrl:]]', '', 'g')), 64), '');
      v_notes := nullif(btrim(regexp_replace(coalesce(v_row ->> 'notes', ''), '[\x00\r\t]', '', 'g')), '');

      -- Preferred contact method
      v_preferred_contact_method := nullif(lower(btrim(coalesce(v_row ->> 'preferred_contact_method', ''))), '');
      IF v_preferred_contact_method IS NOT NULL
         AND v_preferred_contact_method NOT IN ('email', 'phone', 'sms', 'any') THEN
        v_err_field := 'preferred_contact_method';
        v_err_code := 'invalid_contact_method';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;

      -- Optional external ID pair
      v_ext_system := nullif(lower(btrim(coalesce(v_row ->> 'external_system', ''))), '');
      v_ext_id := nullif(btrim(regexp_replace(coalesce(v_row ->> 'external_id', ''), '[[:cntrl:]]', '', 'g')), '');
      IF (v_ext_system IS NOT NULL) <> (v_ext_id IS NOT NULL) THEN
        v_err_field := 'external_system';
        v_err_code := 'invalid_external_system';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;
      IF v_ext_system IS NOT NULL THEN
        IF v_ext_system NOT IN ('van', 'actblue', 'action_network', 'ngp') THEN
          v_err_field := 'external_system';
          v_err_code := 'invalid_external_system';
          RAISE EXCEPTION 'c3a_row_err';
        END IF;
        IF char_length(v_ext_id) > 64 THEN
          v_err_field := 'external_id';
          v_err_code := 'constraint_violation';
          RAISE EXCEPTION 'c3a_row_err';
        END IF;
        IF v_ext_system IN ('actblue', 'ngp') AND NOT v_can_financial THEN
          v_err_field := 'external_system';
          v_err_code := 'forbidden_financial_id';
          RAISE EXCEPTION 'c3a_row_err';
        END IF;
      END IF;

      -- Normalize text arrays
      v_skills := '{}'::text[];
      IF v_row ? 'skills' AND jsonb_typeof(v_row -> 'skills') = 'array' THEN
        SELECT coalesce(array_agg(x), '{}'::text[]) INTO v_raw_arr
        FROM jsonb_array_elements_text(v_row -> 'skills') AS x;
        v_err_field := 'skills';
        v_err_code := 'constraint_violation';
        v_skills := private.normalize_supporter_text_array(v_raw_arr, 20);
      END IF;

      v_availability := '{}'::text[];
      IF v_row ? 'availability' AND jsonb_typeof(v_row -> 'availability') = 'array' THEN
        SELECT coalesce(array_agg(x), '{}'::text[]) INTO v_raw_arr
        FROM jsonb_array_elements_text(v_row -> 'availability') AS x;
        v_err_field := 'availability';
        v_err_code := 'constraint_violation';
        v_availability := private.normalize_supporter_text_array(v_raw_arr, 14);
      END IF;

      v_interests := '{}'::text[];
      IF v_row ? 'interests' AND jsonb_typeof(v_row -> 'interests') = 'array' THEN
        SELECT coalesce(array_agg(x), '{}'::text[]) INTO v_raw_arr
        FROM jsonb_array_elements_text(v_row -> 'interests') AS x;
        v_err_field := 'interests';
        v_err_code := 'constraint_violation';
        v_interests := private.normalize_supporter_text_array(v_raw_arr, 20);
      END IF;

      v_err_field := 'row';
      v_err_code := NULL;

      -- One-way opt-out flags (only truthy values take effect)
      v_raw_bool := lower(btrim(coalesce(v_row ->> 'do_not_contact', '')));
      v_dnc := v_raw_bool IN ('true', '1', 'yes', 'y');
      v_raw_bool := lower(btrim(coalesce(v_row ->> 'do_not_call', '')));
      v_dnc_call := v_raw_bool IN ('true', '1', 'yes', 'y');
      v_raw_bool := lower(btrim(coalesce(v_row ->> 'reminders_opt_out', '')));
      v_rem_opt_out := v_raw_bool IN ('true', '1', 'yes', 'y');
      v_raw_bool := lower(btrim(coalesce(v_row ->> 'broadcast_opt_out', '')));
      v_bcast_opt_out := v_raw_bool IN ('true', '1', 'yes', 'y');

      -- Duplicate lookup: email and external_id ONLY (never phone-merge across different emails)
      SELECT p.id INTO v_email_match
      FROM public.people p
      WHERE p.org_id = p_org_id
        AND lower(p.email) = v_email;

      v_ext_match := NULL;
      IF v_ext_system IS NOT NULL THEN
        SELECT pei.person_id INTO v_ext_match
        FROM public.person_external_ids pei
        WHERE pei.org_id = p_org_id
          AND pei.system = v_ext_system
          AND pei.external_id = v_ext_id;
      END IF;

      IF v_email_match IS NOT NULL AND v_ext_match IS NOT NULL AND v_email_match <> v_ext_match THEN
        v_err_field := 'external_id';
        v_err_code := 'identity_conflict';
        RAISE EXCEPTION 'c3a_row_err';
      END IF;

      v_target_person_id := coalesce(v_email_match, v_ext_match);

      IF v_target_person_id IS NOT NULL THEN
        SELECT * INTO v_target
        FROM public.people p
        WHERE p.id = v_target_person_id
          AND p.org_id = p_org_id
        FOR UPDATE;

        -- ALWAYS apply incoming truthy opt-outs — even in skip_existing mode
        IF v_dnc OR v_dnc_call OR v_rem_opt_out OR v_bcast_opt_out THEN
          UPDATE public.people p
          SET do_not_contact = p.do_not_contact OR v_dnc,
              do_not_contact_at = CASE
                WHEN p.do_not_contact OR v_dnc THEN coalesce(p.do_not_contact_at, now())
                ELSE NULL
              END,
              do_not_call = p.do_not_call OR v_dnc_call,
              do_not_call_at = CASE
                WHEN p.do_not_call OR v_dnc_call THEN coalesce(p.do_not_call_at, now())
                ELSE NULL
              END,
              reminders_opt_out = p.reminders_opt_out OR v_rem_opt_out,
              broadcast_opt_out = p.broadcast_opt_out OR v_bcast_opt_out,
              broadcast_opt_out_at = CASE
                WHEN p.broadcast_opt_out OR v_bcast_opt_out THEN coalesce(p.broadcast_opt_out_at, now())
                ELSE NULL
              END
          WHERE p.id = v_target_person_id
            AND p.org_id = p_org_id;
        END IF;

        IF p_conflict_mode = 'skip_existing' THEN
          v_skipped_count := v_skipped_count + 1;
          CONTINUE;
        END IF;

        -- Check external_id collision on target person BEFORE profile update
        IF v_ext_system IS NOT NULL THEN
          SELECT pei.external_id INTO v_existing_ext_id
          FROM public.person_external_ids pei
          WHERE pei.org_id = p_org_id
            AND pei.person_id = v_target_person_id
            AND pei.system = v_ext_system;

          IF v_existing_ext_id IS NOT NULL AND v_existing_ext_id <> v_ext_id THEN
            v_err_field := 'external_id';
            v_err_code := 'external_id_conflict';
            RAISE EXCEPTION 'c3a_row_err';
          END IF;
        END IF;

        -- Check tag cap BEFORE mutating
        IF cardinality(v_applied_tag_ids) > 0 THEN
          SELECT count(*)::int INTO v_union_tag_count
          FROM (
            SELECT pt.tag_id FROM public.person_tags pt
            WHERE pt.org_id = p_org_id AND pt.person_id = v_target_person_id
            UNION
            SELECT unnest(v_applied_tag_ids)
          ) u;
          IF v_union_tag_count > 20 THEN
            v_err_field := 'tags';
            v_err_code := 'tag_limit_exceeded';
            RAISE EXCEPTION 'c3a_row_err';
          END IF;
        END IF;

        -- Compute merged phone and notes
        IF p_conflict_mode = 'merge_overwrite_profile' THEN
          v_new_phone := coalesce(v_phone, v_target.phone);
        ELSE
          v_new_phone := coalesce(v_target.phone, v_phone);
        END IF;

        IF v_notes IS NOT NULL THEN
          IF btrim(v_target.notes) = '' THEN
            v_merged_notes := left(v_notes, 4000);
          ELSE
            v_merged_notes := left(
              v_target.notes || E'\n\n[Import ' || to_char(v_org_today, 'YYYY-MM-DD') || ']: ' || v_notes,
              4000
            );
          END IF;
        ELSE
          v_merged_notes := v_target.notes;
        END IF;

        UPDATE public.people p
        SET first_name = CASE
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN coalesce(v_first_name, p.first_name)
              ELSE coalesce(nullif(btrim(p.first_name), ''), v_first_name, p.first_name)
            END,
            last_name = CASE
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN coalesce(v_last_name, p.last_name)
              ELSE coalesce(nullif(btrim(p.last_name), ''), v_last_name, p.last_name)
            END,
            phone = v_new_phone,
            bad_phone = CASE
              WHEN v_new_phone IS NOT NULL AND v_new_phone IS DISTINCT FROM p.phone THEN false
              ELSE p.bad_phone
            END,
            ward_precinct = CASE
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN coalesce(v_ward_precinct, p.ward_precinct)
              ELSE coalesce(p.ward_precinct, v_ward_precinct)
            END,
            preferred_language = CASE
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN coalesce(v_preferred_language, p.preferred_language)
              ELSE coalesce(p.preferred_language, v_preferred_language)
            END,
            preferred_contact_method = CASE
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN coalesce(v_preferred_contact_method, p.preferred_contact_method)
              ELSE coalesce(p.preferred_contact_method, v_preferred_contact_method)
            END,
            skills = CASE
              WHEN cardinality(v_skills) = 0 THEN p.skills
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN v_skills
              WHEN cardinality(p.skills) = 0 THEN v_skills
              ELSE p.skills
            END,
            availability = CASE
              WHEN cardinality(v_availability) = 0 THEN p.availability
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN v_availability
              WHEN cardinality(p.availability) = 0 THEN v_availability
              ELSE p.availability
            END,
            interests = CASE
              WHEN cardinality(v_interests) = 0 THEN p.interests
              WHEN p_conflict_mode = 'merge_overwrite_profile' THEN v_interests
              WHEN cardinality(p.interests) = 0 THEN v_interests
              ELSE p.interests
            END,
            notes = v_merged_notes
        WHERE p.id = v_target_person_id
          AND p.org_id = p_org_id;

        IF v_ext_system IS NOT NULL AND v_existing_ext_id IS NULL THEN
          INSERT INTO public.person_external_ids (
            org_id, person_id, system, external_id, created_by
          ) VALUES (
            p_org_id, v_target_person_id, v_ext_system, v_ext_id, p_actor_user_id
          );
        END IF;

        IF cardinality(v_applied_tag_ids) > 0 THEN
          INSERT INTO public.person_tags (org_id, person_id, tag_id, created_by)
          SELECT p_org_id, v_target_person_id, t_id, p_actor_user_id
          FROM unnest(v_applied_tag_ids) AS t_id
          ON CONFLICT DO NOTHING;
        END IF;

        v_merged_count := v_merged_count + 1;
      ELSE
        -- New person: require first_name, last_name, pre-generated UUID & HMAC unsub hash
        IF v_first_name IS NULL OR v_last_name IS NULL THEN
          v_err_field := CASE WHEN v_first_name IS NULL THEN 'first_name' ELSE 'last_name' END;
          v_err_code := 'missing_name';
          RAISE EXCEPTION 'c3a_row_err';
        END IF;

        v_err_field := 'person_id';
        v_err_code := 'constraint_violation';
        v_person_uuid := (v_row ->> 'person_id')::uuid;
        v_unsub_hash := nullif(btrim(coalesce(v_row ->> 'unsubscribe_token_hash', '')), '');
        v_unsub_key_ver := coalesce((v_row ->> 'unsubscribe_key_version')::smallint, 1);

        IF v_person_uuid IS NULL OR v_unsub_hash IS NULL THEN
          RAISE EXCEPTION 'c3a_row_err';
        END IF;

        IF cardinality(v_applied_tag_ids) > 20 THEN
          v_err_field := 'tags';
          v_err_code := 'tag_limit_exceeded';
          RAISE EXCEPTION 'c3a_row_err';
        END IF;

        v_err_field := 'row';
        v_err_code := 'constraint_violation';

        INSERT INTO public.people (
          id,
          org_id,
          first_name,
          last_name,
          email,
          phone,
          ward_precinct,
          preferred_language,
          preferred_contact_method,
          skills,
          availability,
          interests,
          source_code,
          notes,
          do_not_contact,
          do_not_contact_at,
          do_not_call,
          do_not_call_at,
          reminders_opt_out,
          broadcast_opt_out,
          broadcast_opt_out_at,
          unsubscribe_key_version,
          unsubscribe_token_hash
        ) VALUES (
          v_person_uuid,
          p_org_id,
          v_first_name,
          v_last_name,
          v_email,
          v_phone,
          v_ward_precinct,
          v_preferred_language,
          v_preferred_contact_method,
          v_skills,
          v_availability,
          v_interests,
          coalesce(v_source_code, v_default_source_code),
          left(coalesce(v_notes, ''), 4000),
          v_dnc,
          CASE WHEN v_dnc THEN now() ELSE NULL END,
          v_dnc_call,
          CASE WHEN v_dnc_call THEN now() ELSE NULL END,
          v_rem_opt_out,
          v_bcast_opt_out,
          CASE WHEN v_bcast_opt_out THEN now() ELSE NULL END,
          v_unsub_key_ver,
          v_unsub_hash
        );

        IF v_ext_system IS NOT NULL THEN
          INSERT INTO public.person_external_ids (
            org_id, person_id, system, external_id, created_by
          ) VALUES (
            p_org_id, v_person_uuid, v_ext_system, v_ext_id, p_actor_user_id
          );
        END IF;

        IF cardinality(v_applied_tag_ids) > 0 THEN
          INSERT INTO public.person_tags (org_id, person_id, tag_id, created_by)
          SELECT p_org_id, v_person_uuid, t_id, p_actor_user_id
          FROM unnest(v_applied_tag_ids) AS t_id
          ON CONFLICT DO NOTHING;
        END IF;

        v_created_count := v_created_count + 1;
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        v_error_count := v_error_count + 1;
        -- Never leak SQLERRM or raw cell values; closed enum codes only
        IF v_err_code IS NULL OR v_err_code NOT IN (
          'invalid_email',
          'invalid_phone',
          'missing_name',
          'invalid_contact_method',
          'invalid_external_system',
          'forbidden_financial_id',
          'identity_conflict',
          'external_id_conflict',
          'tag_limit_exceeded',
          'constraint_violation'
        ) THEN
          v_err_code := 'constraint_violation';
        END IF;
        IF jsonb_array_length(v_row_errors) < 100 THEN
          v_row_errors := v_row_errors || jsonb_build_array(
            jsonb_build_object(
              'row', v_idx + 1,
              'field', coalesce(v_err_field, 'row'),
              'code', v_err_code
            )
          );
        END IF;
    END;
  END LOOP;

  INSERT INTO public.people_imports (
    org_id,
    created_by_user_id,
    idempotency_key,
    filename,
    conflict_mode,
    default_source_code,
    applied_tag_ids,
    total_rows,
    created_count,
    merged_count,
    skipped_count,
    error_count,
    row_errors
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    v_idempotency_key,
    v_filename,
    p_conflict_mode,
    v_default_source_code,
    v_applied_tag_ids,
    v_total_rows,
    v_created_count,
    v_merged_count,
    v_skipped_count,
    v_error_count,
    v_row_errors
  )
  RETURNING * INTO v_import_row;

  -- PII-free audit log: counts and mode only (no filename, no emails/phones)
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
    'people.imported',
    'people_import',
    v_import_row.id,
    jsonb_build_object(
      'conflict_mode', p_conflict_mode,
      'total_rows', v_total_rows,
      'created_count', v_created_count,
      'merged_count', v_merged_count,
      'skipped_count', v_skipped_count,
      'error_count', v_error_count
    )
  );

  RETURN v_import_row;
END;
$$;

REVOKE ALL ON FUNCTION public.import_people_batch(uuid, uuid, text, text, text, text, text, uuid[], jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_people_batch(uuid, uuid, text, text, text, text, text, uuid[], jsonb)
  TO service_role;

-- 5.2 RPC 2: public.find_duplicate_people (admin aal2 only)
CREATE OR REPLACE FUNCTION public.find_duplicate_people(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_limit integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(coalesce(p_limit, 50), 50));
  v_pairs jsonb;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, false, true);

  WITH candidate_pairs AS (
    SELECT
      p1.id AS p1_id,
      p2.id AS p2_id,
      (p1.phone IS NOT NULL AND p1.phone = p2.phone) AS match_phone,
      (
        lower(btrim(p1.last_name)) = lower(btrim(p2.last_name))
        AND lower(btrim(p1.first_name)) = lower(btrim(p2.first_name))
        AND lower(p1.email) <> lower(p2.email)
      ) AS match_name,
      GREATEST(p1.created_at, p2.created_at) AS latest_created_at
    FROM public.people p1
    INNER JOIN public.people p2
      ON p2.org_id = p1.org_id
     AND p1.id < p2.id
     AND (
       (p1.phone IS NOT NULL AND p1.phone = p2.phone)
       OR (
         lower(btrim(p1.last_name)) = lower(btrim(p2.last_name))
         AND lower(btrim(p1.first_name)) = lower(btrim(p2.first_name))
         AND lower(p1.email) <> lower(p2.email)
       )
     )
    WHERE p1.org_id = p_org_id
    ORDER BY
      (p1.phone IS NOT NULL AND p1.phone = p2.phone) DESC,
      GREATEST(p1.created_at, p2.created_at) DESC,
      p1.id ASC,
      p2.id ASC
    LIMIT v_limit
  ),
  involved_ids AS (
    SELECT p1_id AS person_id FROM candidate_pairs
    UNION
    SELECT p2_id AS person_id FROM candidate_pairs
  ),
  rsvp_stats AS (
    SELECT
      r.person_id,
      count(*) FILTER (WHERE r.status <> 'cancelled')::int AS rsvp_count,
      count(*) FILTER (WHERE r.status = 'attended')::int AS attended_count
    FROM public.rsvps r
    INNER JOIN involved_ids i ON i.person_id = r.person_id
    WHERE r.org_id = p_org_id
    GROUP BY r.person_id
  ),
  activity_stats AS (
    SELECT
      sa.person_id,
      count(*)::int AS activity_count
    FROM public.supporter_activities sa
    INNER JOIN involved_ids i ON i.person_id = sa.person_id
    WHERE sa.org_id = p_org_id
    GROUP BY sa.person_id
  ),
  call_stats AS (
    SELECT
      cr.person_id,
      count(*)::int AS call_count
    FROM public.call_results cr
    INNER JOIN involved_ids i ON i.person_id = cr.person_id
    WHERE cr.org_id = p_org_id
    GROUP BY cr.person_id
  ),
  tag_agg AS (
    SELECT
      pt.person_id,
      coalesce(jsonb_agg(
        jsonb_build_object('id', st.id, 'name', st.name, 'slug', st.slug, 'color', st.color)
        ORDER BY st.name ASC
      ), '[]'::jsonb) AS tags
    FROM public.person_tags pt
    INNER JOIN involved_ids i ON i.person_id = pt.person_id
    INNER JOIN public.supporter_tags st
      ON st.id = pt.tag_id
     AND st.org_id = pt.org_id
    WHERE pt.org_id = p_org_id
    GROUP BY pt.person_id
  ),
  ext_agg AS (
    SELECT
      pei.person_id,
      coalesce(jsonb_agg(
        jsonb_build_object('system', pei.system, 'external_id', pei.external_id)
        ORDER BY pei.system ASC
      ), '[]'::jsonb) AS external_ids
    FROM public.person_external_ids pei
    INNER JOIN involved_ids i ON i.person_id = pei.person_id
    WHERE pei.org_id = p_org_id
    GROUP BY pei.person_id
  ),
  summaries AS (
    SELECT
      p.id,
      jsonb_build_object(
        'id', p.id,
        'first_name', p.first_name,
        'last_name', p.last_name,
        'email', p.email,
        'phone', p.phone,
        'preferred_language', p.preferred_language,
        'ward_precinct', p.ward_precinct,
        'preferred_contact_method', p.preferred_contact_method,
        'source_code', p.source_code,
        'owner_person_id', p.owner_person_id,
        'do_not_contact', p.do_not_contact,
        'do_not_call', p.do_not_call,
        'reminders_opt_out', p.reminders_opt_out,
        'broadcast_opt_out', p.broadcast_opt_out,
        'bad_email', p.bad_email,
        'bad_phone', p.bad_phone,
        'has_portal_account', EXISTS (
          SELECT 1 FROM public.person_accounts pa
          WHERE pa.org_id = p_org_id AND pa.person_id = p.id
        ),
        'rsvp_count', coalesce(rs.rsvp_count, 0),
        'attended_count', coalesce(rs.attended_count, 0),
        'activity_count', coalesce(asx.activity_count, 0),
        'call_count', coalesce(cs.call_count, 0),
        'tags', coalesce(ta.tags, '[]'::jsonb),
        'external_ids', coalesce(ea.external_ids, '[]'::jsonb),
        'created_at', p.created_at
      ) AS summary
    FROM public.people p
    INNER JOIN involved_ids i ON i.person_id = p.id
    LEFT JOIN rsvp_stats rs ON rs.person_id = p.id
    LEFT JOIN activity_stats asx ON asx.person_id = p.id
    LEFT JOIN call_stats cs ON cs.person_id = p.id
    LEFT JOIN tag_agg ta ON ta.person_id = p.id
    LEFT JOIN ext_agg ea ON ea.person_id = p.id
    WHERE p.org_id = p_org_id
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'match_reason', CASE WHEN cp.match_phone THEN 'exact_phone' ELSE 'same_name_different_email' END,
      'match_reasons', array_remove(ARRAY[
        CASE WHEN cp.match_phone THEN 'exact_phone' END,
        CASE WHEN cp.match_name THEN 'same_name_different_email' END
      ], NULL),
      'person_a', s1.summary,
      'person_b', s2.summary
    )
    ORDER BY cp.match_phone DESC, cp.latest_created_at DESC, cp.p1_id ASC, cp.p2_id ASC
  ), '[]'::jsonb)
  INTO v_pairs
  FROM candidate_pairs cp
  INNER JOIN summaries s1 ON s1.id = cp.p1_id
  INNER JOIN summaries s2 ON s2.id = cp.p2_id;

  RETURN jsonb_build_object('pairs', v_pairs);
END;
$$;

REVOKE ALL ON FUNCTION public.find_duplicate_people(uuid, uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_duplicate_people(uuid, uuid, text, integer)
  TO service_role;

-- 5.3 RPC 3: public.merge_supporter_people (admin aal2 only, global lock order, 15 FKs + 2 alias tables)
CREATE OR REPLACE FUNCTION public.merge_supporter_people(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_primary_person_id uuid,
  p_secondary_person_id uuid,
  p_field_overrides jsonb DEFAULT '{}'::jsonb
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
  v_merged_skills text[];
  v_merged_availability text[];
  v_merged_interests text[];
  v_merged_notes text;
  v_rsvp_rec record;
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
  v_moved_rsvps integer := 0;
  v_cancelled_rsvps integer := 0;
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
  -- GLOBAL LOCK HIERARCHY: shifts -> people -> call_queue_items -> rsvps -> person_accounts
  -- -------------------------------------------------------------------------
  -- 1. shifts (ORDER BY id ASC)
  PERFORM s.id
  FROM public.shifts s
  WHERE s.org_id = p_org_id
    AND s.id IN (
      SELECT r.shift_id
      FROM public.rsvps r
      WHERE r.org_id = p_org_id
        AND r.person_id IN (p_primary_person_id, p_secondary_person_id)
        AND r.status <> 'cancelled'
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

  -- 5. person_accounts (ORDER BY id ASC)
  PERFORM pa.id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.person_id IN (p_primary_person_id, p_secondary_person_id)
  ORDER BY pa.id ASC
  FOR UPDATE;

  -- -------------------------------------------------------------------------
  -- Pre-flight conflict guards
  -- -------------------------------------------------------------------------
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

  -- Release expired leases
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

  -- Compute surviving scalar fields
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

  -- Conservative OR-merge of all 4 opt-out/DNC flags with earliest *_at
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

  -- Referral code: keep primary's if present, else adopt secondary's
  v_surviving_ref_code := coalesce(v_primary.referral_code, v_secondary.referral_code);

  -- Array set-union with deterministic truncation BEFORE normalize_supporter_text_array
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
  -- Reconcile ALL 15 FKs + 2 Alias Tables
  -- -------------------------------------------------------------------------

  -- FK 1: rsvps(person_id, org_id) — shared active shifts ranked attended > no_show > confirmed (primary wins ties)
  FOR v_rsvp_rec IN
    SELECT
      pr.id AS primary_rsvp_id,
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

  -- FK 12: person_tags(person_id, org_id) — union up to 20 tags (primary first, oldest secondary next)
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

  -- FK 13: call_queue_items(person_id, org_id) + call_results(queue_item_id, ...)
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
      -- Case A: primary already in session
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
      -- Case B: primary absent from session — clone cleaned item for primary, repoint call_results, delete secondary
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

  -- If surviving person is DNC/do_not_call, suppress any other pending primary queue items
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

  -- 16-17: Alias tables (keep chained merges C -> B -> A alive)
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
      skills = v_merged_skills,
      availability = v_merged_availability,
      interests = v_merged_interests,
      notes = v_merged_notes
  WHERE id = p_primary_person_id AND org_id = p_org_id;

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

REVOKE ALL ON FUNCTION public.merge_supporter_people(uuid, uuid, text, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_supporter_people(uuid, uuid, text, uuid, uuid, jsonb)
  TO service_role;

-- 5.4 RPC 4: public.create_broadcast_email
CREATE OR REPLACE FUNCTION public.create_broadcast_email(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_title text,
  p_subject text,
  p_preview_text text DEFAULT NULL,
  p_body_markdown text DEFAULT NULL,
  p_cta_label text DEFAULT NULL,
  p_cta_url text DEFAULT NULL,
  p_audience_type text DEFAULT NULL,
  p_segment_id uuid DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
  p_event_rsvp_scope text DEFAULT NULL
)
RETURNS public.broadcast_emails
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_req_financial boolean := false;
  v_seg public.saved_segments;
  v_row public.broadcast_emails;
  v_preview text := nullif(btrim(coalesce(p_preview_text, '')), '');
  v_cta_label text := nullif(btrim(coalesce(p_cta_label, '')), '');
  v_cta_url text := nullif(btrim(coalesce(p_cta_url, '')), '');
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);

  IF p_audience_type IS NULL OR p_audience_type NOT IN ('segment', 'event_attendees') THEN
    RAISE EXCEPTION 'Invalid audience_type' USING ERRCODE = '22023';
  END IF;

  IF p_body_markdown IS NULL OR char_length(btrim(p_body_markdown)) NOT BETWEEN 1 AND 20000 THEN
    RAISE EXCEPTION 'Invalid body_markdown' USING ERRCODE = '22023';
  END IF;

  IF (v_cta_label IS NULL) <> (v_cta_url IS NULL) THEN
    RAISE EXCEPTION 'cta_label and cta_url must both be provided or both omitted' USING ERRCODE = '22023';
  END IF;

  IF p_audience_type = 'segment' THEN
    IF p_segment_id IS NULL OR p_event_id IS NOT NULL OR p_event_rsvp_scope IS NOT NULL THEN
      RAISE EXCEPTION 'segment audience requires segment_id only' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_seg
    FROM public.saved_segments ss
    WHERE ss.id = p_segment_id AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    v_req_financial := v_seg.requires_financial_access
      OR coalesce(v_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge';

    IF v_req_financial AND NOT coalesce(
      private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF p_event_id IS NULL OR p_segment_id IS NOT NULL
       OR p_event_rsvp_scope IS NULL
       OR p_event_rsvp_scope NOT IN ('confirmed', 'attended', 'all_active') THEN
      RAISE EXCEPTION 'event_attendees audience requires event_id and valid event_rsvp_scope' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = p_event_id AND e.org_id = p_org_id
    ) THEN
      RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
    END IF;

    v_req_financial := false;
  END IF;

  INSERT INTO public.broadcast_emails (
    org_id,
    created_by_user_id,
    title,
    subject,
    preview_text,
    body_markdown,
    cta_label,
    cta_url,
    audience_type,
    segment_id,
    event_id,
    event_rsvp_scope,
    requires_financial_access,
    status
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    btrim(p_title),
    btrim(p_subject),
    v_preview,
    p_body_markdown,
    v_cta_label,
    v_cta_url,
    p_audience_type,
    p_segment_id,
    p_event_id,
    p_event_rsvp_scope,
    v_req_financial,
    'draft'
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'broadcast.created',
    'broadcast_email',
    v_row.id,
    jsonb_build_object(
      'audience_type', v_row.audience_type,
      'requires_financial_access', v_row.requires_financial_access
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.create_broadcast_email(uuid, uuid, text, text, text, text, text, text, text, text, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_broadcast_email(uuid, uuid, text, text, text, text, text, text, text, text, uuid, uuid, text)
  TO service_role;

-- 5.5 RPC 5: public.update_broadcast_email
CREATE OR REPLACE FUNCTION public.update_broadcast_email(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_broadcast_id uuid,
  p_title text,
  p_subject text,
  p_preview_text text DEFAULT NULL,
  p_body_markdown text DEFAULT NULL,
  p_cta_label text DEFAULT NULL,
  p_cta_url text DEFAULT NULL,
  p_audience_type text DEFAULT NULL,
  p_segment_id uuid DEFAULT NULL,
  p_event_id uuid DEFAULT NULL,
  p_event_rsvp_scope text DEFAULT NULL
)
RETURNS public.broadcast_emails
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.broadcast_emails;
  v_cur_seg public.saved_segments;
  v_new_seg public.saved_segments;
  v_can_financial boolean;
  v_new_req_financial boolean := false;
  v_row public.broadcast_emails;
  v_preview text := nullif(btrim(coalesce(p_preview_text, '')), '');
  v_cta_label text := nullif(btrim(coalesce(p_cta_label, '')), '');
  v_cta_url text := nullif(btrim(coalesce(p_cta_url, '')), '');
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);
  v_can_financial := coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  );

  SELECT * INTO v_existing
  FROM public.broadcast_emails be
  WHERE be.id = p_broadcast_id AND be.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Broadcast email not found' USING ERRCODE = 'P0002';
  END IF;

  -- Check BOTH stored requires_financial_access AND live linked saved_segments
  IF v_existing.requires_financial_access AND NOT v_can_financial THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
  END IF;

  IF v_existing.audience_type = 'segment' AND v_existing.segment_id IS NOT NULL THEN
    SELECT * INTO v_cur_seg
    FROM public.saved_segments ss
    WHERE ss.id = v_existing.segment_id AND ss.org_id = p_org_id;

    IF FOUND AND (v_cur_seg.requires_financial_access OR coalesce(v_cur_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge')
       AND NOT v_can_financial THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_existing.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft broadcasts may be edited' USING ERRCODE = 'P0001';
  END IF;

  IF p_audience_type IS NULL OR p_audience_type NOT IN ('segment', 'event_attendees') THEN
    RAISE EXCEPTION 'Invalid audience_type' USING ERRCODE = '22023';
  END IF;

  IF p_body_markdown IS NULL OR char_length(btrim(p_body_markdown)) NOT BETWEEN 1 AND 20000 THEN
    RAISE EXCEPTION 'Invalid body_markdown' USING ERRCODE = '22023';
  END IF;

  IF (v_cta_label IS NULL) <> (v_cta_url IS NULL) THEN
    RAISE EXCEPTION 'cta_label and cta_url must both be provided or both omitted' USING ERRCODE = '22023';
  END IF;

  IF p_audience_type = 'segment' THEN
    IF p_segment_id IS NULL OR p_event_id IS NOT NULL OR p_event_rsvp_scope IS NOT NULL THEN
      RAISE EXCEPTION 'segment audience requires segment_id only' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_new_seg
    FROM public.saved_segments ss
    WHERE ss.id = p_segment_id AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    v_new_req_financial := v_new_seg.requires_financial_access
      OR coalesce(v_new_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge';

    IF v_new_req_financial AND NOT v_can_financial THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF p_event_id IS NULL OR p_segment_id IS NOT NULL
       OR p_event_rsvp_scope IS NULL
       OR p_event_rsvp_scope NOT IN ('confirmed', 'attended', 'all_active') THEN
      RAISE EXCEPTION 'event_attendees audience requires event_id and valid event_rsvp_scope' USING ERRCODE = '22023';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.events e
      WHERE e.id = p_event_id AND e.org_id = p_org_id
    ) THEN
      RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
    END IF;

    v_new_req_financial := false;
  END IF;

  UPDATE public.broadcast_emails
  SET title = btrim(p_title),
      subject = btrim(p_subject),
      preview_text = v_preview,
      body_markdown = p_body_markdown,
      cta_label = v_cta_label,
      cta_url = v_cta_url,
      audience_type = p_audience_type,
      segment_id = p_segment_id,
      event_id = p_event_id,
      event_rsvp_scope = p_event_rsvp_scope,
      requires_financial_access = v_new_req_financial
  WHERE id = p_broadcast_id AND org_id = p_org_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'broadcast.updated',
    'broadcast_email',
    v_row.id,
    jsonb_build_object(
      'audience_type', v_row.audience_type,
      'requires_financial_access', v_row.requires_financial_access
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_broadcast_email(uuid, uuid, text, uuid, text, text, text, text, text, text, text, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_broadcast_email(uuid, uuid, text, uuid, text, text, text, text, text, text, text, uuid, uuid, text)
  TO service_role;

-- 5.6 RPC 6: public.delete_broadcast_email
CREATE OR REPLACE FUNCTION public.delete_broadcast_email(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_broadcast_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.broadcast_emails;
  v_cur_seg public.saved_segments;
  v_can_financial boolean;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, false);
  v_can_financial := coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  );

  SELECT * INTO v_existing
  FROM public.broadcast_emails be
  WHERE be.id = p_broadcast_id AND be.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Broadcast email not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing.requires_financial_access AND NOT v_can_financial THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
  END IF;

  IF v_existing.audience_type = 'segment' AND v_existing.segment_id IS NOT NULL THEN
    SELECT * INTO v_cur_seg
    FROM public.saved_segments ss
    WHERE ss.id = v_existing.segment_id AND ss.org_id = p_org_id;

    IF FOUND AND (v_cur_seg.requires_financial_access OR coalesce(v_cur_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge')
       AND NOT v_can_financial THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_existing.status <> 'draft' THEN
    RAISE EXCEPTION 'Only draft broadcasts may be deleted' USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM public.broadcast_emails
  WHERE id = p_broadcast_id AND org_id = p_org_id;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'broadcast.deleted',
    'broadcast_email',
    p_broadcast_id,
    jsonb_build_object('audience_type', v_existing.audience_type)
  );

  RETURN jsonb_build_object('deleted', true, 'broadcast_id', p_broadcast_id);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_broadcast_email(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_broadcast_email(uuid, uuid, text, uuid)
  TO service_role;

-- 5.7 RPC 7: public.queue_broadcast_email (admin aal2 only)
CREATE OR REPLACE FUNCTION public.queue_broadcast_email(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_broadcast_id uuid,
  p_expected_updated_at timestamptz,
  p_expected_segment_hash text DEFAULT NULL
)
RETURNS public.broadcast_emails
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_broadcast public.broadcast_emails;
  v_seg public.saved_segments;
  v_event_status text;
  v_can_financial boolean;
  v_live_req_financial boolean := false;
  v_live_seg_hash text;
  v_recipient_count integer := 0;
  v_row public.broadcast_emails;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, true);
  v_can_financial := coalesce(
    private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal),
    false
  );

  SELECT * INTO v_broadcast
  FROM public.broadcast_emails be
  WHERE be.id = p_broadcast_id AND be.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Broadcast email not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_broadcast.status <> 'draft' THEN
    RAISE EXCEPTION 'Broadcast is not in draft status' USING ERRCODE = 'P0001';
  END IF;

  IF p_expected_updated_at IS NULL OR v_broadcast.updated_at <> p_expected_updated_at THEN
    RAISE EXCEPTION 'draft_modified' USING ERRCODE = 'P0001';
  END IF;

  DROP TABLE IF EXISTS pg_temp._c3a_bcast_recips;
  CREATE TEMP TABLE _c3a_bcast_recips (
    person_id uuid NOT NULL,
    email_hash text PRIMARY KEY
  ) ON COMMIT DROP;

  IF v_broadcast.audience_type = 'segment' THEN
    SELECT * INTO v_seg
    FROM public.saved_segments ss
    WHERE ss.id = v_broadcast.segment_id AND ss.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
    END IF;

    v_live_req_financial := v_seg.requires_financial_access
      OR coalesce(v_seg.filter_spec ->> 'activity_type', '') = 'donation_pledge';

    IF v_live_req_financial AND NOT v_can_financial THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required' USING ERRCODE = '42501';
    END IF;

    v_live_seg_hash := encode(pg_catalog.sha256(convert_to(v_seg.filter_spec::text, 'UTF8')), 'hex');
    IF p_expected_segment_hash IS NULL OR lower(btrim(p_expected_segment_hash)) <> v_live_seg_hash THEN
      RAISE EXCEPTION 'segment_modified' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO pg_temp._c3a_bcast_recips (person_id, email_hash)
    SELECT DISTINCT ON (lower(p.email))
      p.id,
      encode(
        pg_catalog.sha256(
          convert_to(p_org_id::text || ':' || p_broadcast_id::text || ':' || lower(p.email), 'UTF8')
        ),
        'hex'
      )
    FROM private.segment_matching_people(p_org_id, v_seg.filter_spec, v_can_financial, false) smp
    INNER JOIN public.people p
      ON p.id = smp.person_id
     AND p.org_id = p_org_id
    WHERE p.do_not_contact = false
      AND p.bad_email = false
      AND p.broadcast_opt_out = false
      AND NOT EXISTS (
        SELECT 1 FROM public.email_suppressions es
        WHERE es.email = lower(p.email)
      )
    ORDER BY lower(p.email), p.created_at ASC, p.id ASC;
  ELSE
    SELECT e.status INTO v_event_status
    FROM public.events e
    WHERE e.id = v_broadcast.event_id AND e.org_id = p_org_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Event not found' USING ERRCODE = 'P0002';
    END IF;

    IF v_event_status <> 'published' THEN
      RAISE EXCEPTION 'Event must be published to queue attendee broadcasts' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO pg_temp._c3a_bcast_recips (person_id, email_hash)
    SELECT DISTINCT ON (lower(p.email))
      p.id,
      encode(
        pg_catalog.sha256(
          convert_to(p_org_id::text || ':' || p_broadcast_id::text || ':' || lower(p.email), 'UTF8')
        ),
        'hex'
      )
    FROM public.rsvps r
    INNER JOIN public.people p
      ON p.id = r.person_id
     AND p.org_id = r.org_id
    WHERE r.org_id = p_org_id
      AND r.event_id = v_broadcast.event_id
      AND (
        (v_broadcast.event_rsvp_scope = 'confirmed' AND r.status = 'confirmed')
        OR (v_broadcast.event_rsvp_scope = 'attended' AND r.status = 'attended')
        OR (v_broadcast.event_rsvp_scope = 'all_active' AND r.status IN ('confirmed', 'attended'))
      )
      AND p.do_not_contact = false
      AND p.bad_email = false
      AND p.broadcast_opt_out = false
      AND NOT EXISTS (
        SELECT 1 FROM public.email_suppressions es
        WHERE es.email = lower(p.email)
      )
    ORDER BY lower(p.email), p.created_at ASC, p.id ASC;
  END IF;

  -- Check count BEFORE inserting any broadcast_sends rows
  SELECT count(*)::int INTO v_recipient_count
  FROM pg_temp._c3a_bcast_recips;

  IF v_recipient_count = 0 THEN
    RAISE EXCEPTION 'empty_audience' USING ERRCODE = '22023';
  END IF;

  IF v_recipient_count > 5000 THEN
    RAISE EXCEPTION 'recipient_cap_exceeded' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.broadcast_sends (
    org_id,
    broadcast_id,
    person_id,
    recipient_email_hash,
    status
  )
  SELECT
    p_org_id,
    p_broadcast_id,
    t.person_id,
    t.email_hash,
    'pending'
  FROM pg_temp._c3a_bcast_recips t
  ON CONFLICT (broadcast_id, recipient_email_hash) DO NOTHING;

  UPDATE public.broadcast_emails
  SET status = 'queued',
      queued_at = now(),
      queued_by_user_id = p_actor_user_id,
      recipient_snapshot_count = v_recipient_count,
      requires_financial_access = v_live_req_financial
  WHERE id = p_broadcast_id AND org_id = p_org_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'broadcast.queued',
    'broadcast_email',
    v_row.id,
    jsonb_build_object(
      'audience_type', v_row.audience_type,
      'recipient_snapshot_count', v_recipient_count,
      'requires_financial_access', v_live_req_financial
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.queue_broadcast_email(uuid, uuid, text, uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_broadcast_email(uuid, uuid, text, uuid, timestamptz, text)
  TO service_role;

-- 5.8 RPC 8: public.cancel_broadcast_email (admin aal2 only)
CREATE OR REPLACE FUNCTION public.cancel_broadcast_email(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_broadcast_id uuid
)
RETURNS public.broadcast_emails
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_broadcast public.broadcast_emails;
  v_cancelled_sends integer := 0;
  v_row public.broadcast_emails;
BEGIN
  PERFORM private.require_c3a_org_staff(p_org_id, p_actor_user_id, p_actor_aal, true, true);

  SELECT * INTO v_broadcast
  FROM public.broadcast_emails be
  WHERE be.id = p_broadcast_id AND be.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Broadcast email not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_broadcast.status IN ('sent', 'cancelled') THEN
    RAISE EXCEPTION 'broadcast_not_cancellable' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.broadcast_sends
  SET status = 'cancelled',
      claim_expires_at = NULL
  WHERE org_id = p_org_id
    AND broadcast_id = p_broadcast_id
    AND status = 'pending';
  GET DIAGNOSTICS v_cancelled_sends = ROW_COUNT;

  UPDATE public.broadcast_emails
  SET status = 'cancelled',
      cancelled_at = now()
  WHERE id = p_broadcast_id AND org_id = p_org_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'broadcast.cancelled',
    'broadcast_email',
    v_row.id,
    jsonb_build_object('cancelled_pending_sends', v_cancelled_sends)
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_broadcast_email(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_broadcast_email(uuid, uuid, text, uuid)
  TO service_role;

-- 5.9 RPC 9: public.claim_broadcast_sends_batch
CREATE OR REPLACE FUNCTION public.claim_broadcast_sends_batch(
  p_limit integer DEFAULT 25,
  p_per_org_cap integer DEFAULT 50
)
RETURNS TABLE (
  id uuid,
  org_id uuid,
  broadcast_id uuid,
  person_id uuid,
  recipient_email_hash text,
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
  v_limit integer := GREATEST(1, LEAST(coalesce(p_limit, 25), 100));
  v_per_org_cap integer := GREATEST(1, LEAST(coalesce(p_per_org_cap, 50), 200));
  v_now timestamptz := now();
BEGIN
  -- Phase 1: 23h idempotency cutoff — frozen rows past 23h become unknown
  WITH expired_frozen AS (
    UPDATE public.broadcast_sends bs
    SET status = 'unknown',
        last_error = 'idempotency_window_expired',
        claim_expires_at = NULL
    WHERE bs.id IN (
      SELECT s.id
      FROM public.broadcast_sends s
      WHERE (
        (s.status = 'pending' AND s.next_attempt_at <= v_now)
        OR (s.status = 'processing' AND s.claim_expires_at <= v_now)
      )
        AND s.payload_frozen_at IS NOT NULL
        AND s.payload_frozen_at < v_now - interval '23 hours'
      FOR UPDATE OF s SKIP LOCKED
    )
    RETURNING bs.broadcast_id, bs.org_id
  ),
  expired_counts AS (
    SELECT ef.broadcast_id, ef.org_id, count(*)::int AS cnt
    FROM expired_frozen ef
    GROUP BY ef.broadcast_id, ef.org_id
  )
  UPDATE public.broadcast_emails be
  SET unknown_count = be.unknown_count + ec.cnt
  FROM expired_counts ec
  WHERE be.id = ec.broadcast_id
    AND be.org_id = ec.org_id;

  -- Phase 2a: Cancel stale processing rows whose parent broadcast was cancelled
  UPDATE public.broadcast_sends bs
  SET status = 'cancelled',
      claim_expires_at = NULL
  WHERE bs.id IN (
    SELECT s.id
    FROM public.broadcast_sends s
    INNER JOIN public.broadcast_emails be
      ON be.id = s.broadcast_id AND be.org_id = s.org_id
    WHERE s.status = 'processing'
      AND s.claim_expires_at <= v_now
      AND be.status = 'cancelled'
    FOR UPDATE OF s SKIP LOCKED
  );

  -- Phase 2b: Exhausted stale processing rows (attempt_count >= 3) -> unknown (if frozen) or failed
  WITH exhausted AS (
    UPDATE public.broadcast_sends bs
    SET status = CASE WHEN bs.payload_frozen_at IS NOT NULL THEN 'unknown' ELSE 'failed' END,
        last_error = CASE WHEN bs.payload_frozen_at IS NOT NULL THEN 'lease_exhausted_frozen' ELSE 'max_attempts_exceeded' END,
        claim_expires_at = NULL
    WHERE bs.id IN (
      SELECT s.id
      FROM public.broadcast_sends s
      WHERE s.status = 'processing'
        AND s.claim_expires_at <= v_now
        AND s.attempt_count >= 3
      FOR UPDATE OF s SKIP LOCKED
    )
    RETURNING bs.broadcast_id, bs.org_id, bs.status
  ),
  exhausted_counts AS (
    SELECT
      ex.broadcast_id,
      ex.org_id,
      count(*) FILTER (WHERE ex.status = 'unknown')::int AS unk_cnt,
      count(*) FILTER (WHERE ex.status = 'failed')::int AS fail_cnt
    FROM exhausted ex
    GROUP BY ex.broadcast_id, ex.org_id
  )
  UPDATE public.broadcast_emails be
  SET unknown_count = be.unknown_count + ec.unk_cnt,
      failed_count = be.failed_count + ec.fail_cnt
  FROM exhausted_counts ec
  WHERE be.id = ec.broadcast_id
    AND be.org_id = ec.org_id;

  -- Phase 3: Claim eligible rows with per-org fairness cap
  DROP TABLE IF EXISTS pg_temp._c3a_claimed_ids;
  CREATE TEMP TABLE _c3a_claimed_ids (
    id uuid PRIMARY KEY,
    broadcast_id uuid NOT NULL,
    org_id uuid NOT NULL
  ) ON COMMIT DROP;

  WITH ranked AS (
    SELECT
      s.id,
      s.broadcast_id,
      s.org_id,
      s.next_attempt_at,
      s.created_at,
      row_number() OVER (
        PARTITION BY s.org_id
        ORDER BY s.next_attempt_at ASC, s.created_at ASC, s.id ASC
      ) AS org_rn
    FROM public.broadcast_sends s
    INNER JOIN public.broadcast_emails be
      ON be.id = s.broadcast_id AND be.org_id = s.org_id
    INNER JOIN public.orgs o
      ON o.id = s.org_id
    WHERE o.status = 'active'
      AND be.status IN ('queued', 'sending')
      AND s.attempt_count < 3
      AND (s.payload_frozen_at IS NULL OR s.payload_frozen_at >= v_now - interval '23 hours')
      AND (
        (s.status = 'pending' AND s.next_attempt_at <= v_now)
        OR (s.status = 'processing' AND s.claim_expires_at <= v_now)
      )
  ),
  capped AS (
    SELECT r.id
    FROM ranked r
    WHERE r.org_rn <= v_per_org_cap
    ORDER BY r.next_attempt_at ASC, r.created_at ASC, r.id ASC
    LIMIT v_limit
  ),
  locked AS (
    SELECT bs.id, bs.broadcast_id, bs.org_id
    FROM public.broadcast_sends bs
    INNER JOIN capped c ON c.id = bs.id
    WHERE (
      (bs.status = 'pending' AND bs.next_attempt_at <= v_now)
      OR (bs.status = 'processing' AND bs.claim_expires_at <= v_now)
    )
    FOR UPDATE OF bs SKIP LOCKED
  )
  INSERT INTO pg_temp._c3a_claimed_ids (id, broadcast_id, org_id)
  SELECT l.id, l.broadcast_id, l.org_id FROM locked l;

  -- Transition parent broadcasts from queued -> sending
  UPDATE public.broadcast_emails be
  SET status = 'sending'
  WHERE be.status = 'queued'
    AND EXISTS (
      SELECT 1 FROM pg_temp._c3a_claimed_ids ci
      WHERE ci.broadcast_id = be.id AND ci.org_id = be.org_id
    );

  RETURN QUERY
  UPDATE public.broadcast_sends bs
  SET status = 'processing',
      attempt_count = (bs.attempt_count + 1)::smallint,
      claim_expires_at = v_now + interval '5 minutes'
  FROM pg_temp._c3a_claimed_ids ci
  WHERE bs.id = ci.id
  RETURNING
    bs.id,
    bs.org_id,
    bs.broadcast_id,
    bs.person_id,
    bs.recipient_email_hash,
    bs.attempt_count,
    bs.claim_expires_at,
    bs.rendered_payload,
    bs.payload_frozen_at;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_broadcast_sends_batch(integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_broadcast_sends_batch(integer, integer)
  TO service_role;

-- 5.10 RPC 10: public.complete_broadcast_email_if_done (never overwrites 'cancelled')
CREATE OR REPLACE FUNCTION public.complete_broadcast_email_if_done(
  p_broadcast_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_updated integer := 0;
  v_status text;
BEGIN
  UPDATE public.broadcast_emails be
  SET status = 'sent',
      completed_at = now()
  WHERE be.id = p_broadcast_id
    AND be.status IN ('queued', 'sending')
    AND NOT EXISTS (
      SELECT 1
      FROM public.broadcast_sends bs
      WHERE bs.broadcast_id = be.id
        AND bs.org_id = be.org_id
        AND bs.status IN ('pending', 'processing')
    )
  RETURNING be.status INTO v_status;
  GET DIAGNOSTICS v_updated = ROW_COUNT;

  IF v_updated = 0 THEN
    SELECT be.status INTO v_status
    FROM public.broadcast_emails be
    WHERE be.id = p_broadcast_id;
  END IF;

  RETURN jsonb_build_object(
    'completed', v_updated = 1,
    'status', v_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_broadcast_email_if_done(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_broadcast_email_if_done(uuid)
  TO service_role;

-- 5.11 RPC 11: public.record_broadcast_webhook_event (idempotent bounce/complaint attribution)
CREATE OR REPLACE FUNCTION public.record_broadcast_webhook_event(
  p_event_type text,
  p_provider_message_id text DEFAULT NULL,
  p_broadcast_send_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_send public.broadcast_sends;
  v_row_count integer := 0;
BEGIN
  IF p_event_type IS NULL OR p_event_type NOT IN ('hard_bounce', 'complaint') THEN
    RAISE EXCEPTION 'Invalid event type' USING ERRCODE = '22023';
  END IF;

  IF p_provider_message_id IS NOT NULL AND btrim(p_provider_message_id) <> '' THEN
    SELECT * INTO v_send
    FROM public.broadcast_sends bs
    WHERE bs.provider_message_id = btrim(p_provider_message_id);
  END IF;

  IF v_send.id IS NULL AND p_broadcast_send_id IS NOT NULL THEN
    SELECT * INTO v_send
    FROM public.broadcast_sends bs
    WHERE bs.id = p_broadcast_send_id;
  END IF;

  IF v_send.id IS NULL THEN
    RETURN jsonb_build_object('matched', false, 'incremented', false);
  END IF;

  IF p_event_type = 'hard_bounce' THEN
    UPDATE public.broadcast_sends
    SET bounced_at = now()
    WHERE id = v_send.id
      AND bounced_at IS NULL;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    IF v_row_count = 1 THEN
      UPDATE public.broadcast_emails
      SET bounced_count = bounced_count + 1
      WHERE id = v_send.broadcast_id
        AND org_id = v_send.org_id;
    END IF;
  ELSE
    UPDATE public.broadcast_sends
    SET complained_at = now()
    WHERE id = v_send.id
      AND complained_at IS NULL;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    IF v_row_count = 1 THEN
      UPDATE public.broadcast_emails
      SET complained_count = complained_count + 1
      WHERE id = v_send.broadcast_id
        AND org_id = v_send.org_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'matched', true,
    'incremented', v_row_count = 1,
    'broadcast_id', v_send.broadcast_id,
    'broadcast_send_id', v_send.id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_broadcast_webhook_event(text, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_broadcast_webhook_event(text, text, uuid)
  TO service_role;

-- 5.12 RPC 12: public.update_supporter_profile_from_portal
CREATE OR REPLACE FUNCTION public.update_supporter_profile_from_portal(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_patch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_person_id uuid;
  v_existing public.people;
  v_updated public.people;
  v_key text;
  v_allowed_keys text[] := ARRAY[
    'first_name',
    'last_name',
    'phone',
    'preferred_language',
    'availability',
    'interests',
    'preferred_contact_method',
    'reminders_opt_out',
    'broadcast_opt_out'
  ];
  v_updated_fields text[] := '{}'::text[];
  v_first_name text;
  v_last_name text;
  v_phone text;
  v_preferred_language text;
  v_availability text[];
  v_interests text[];
  v_preferred_contact_method text;
  v_reminders_opt_out boolean;
  v_broadcast_opt_out boolean;
  v_raw_arr text[];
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

  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'p_patch must be a JSON object' USING ERRCODE = '22023';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_patch)
  LOOP
    IF NOT (v_key = ANY(v_allowed_keys)) THEN
      RAISE EXCEPTION 'Disallowed profile field: %', v_key USING ERRCODE = '22023';
    END IF;
    v_updated_fields := array_append(v_updated_fields, v_key);
  END LOOP;

  -- Derive person_id strictly from person_accounts inside SQL
  SELECT pa.person_id INTO v_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id;

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'No linked supporter account for this organization' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.people p
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supporter profile not found' USING ERRCODE = 'P0002';
  END IF;

  v_first_name := v_existing.first_name;
  v_last_name := v_existing.last_name;
  v_phone := v_existing.phone;
  v_preferred_language := v_existing.preferred_language;
  v_availability := v_existing.availability;
  v_interests := v_existing.interests;
  v_preferred_contact_method := v_existing.preferred_contact_method;
  v_reminders_opt_out := v_existing.reminders_opt_out;
  v_broadcast_opt_out := v_existing.broadcast_opt_out;

  IF p_patch ? 'first_name' THEN
    IF jsonb_typeof(p_patch -> 'first_name') <> 'string' THEN
      RAISE EXCEPTION 'first_name must be a string' USING ERRCODE = '22023';
    END IF;
    v_first_name := btrim(p_patch ->> 'first_name');
    IF char_length(v_first_name) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'first_name must be 1-80 characters' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'last_name' THEN
    IF jsonb_typeof(p_patch -> 'last_name') <> 'string' THEN
      RAISE EXCEPTION 'last_name must be a string' USING ERRCODE = '22023';
    END IF;
    v_last_name := btrim(p_patch ->> 'last_name');
    IF char_length(v_last_name) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'last_name must be 1-80 characters' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'phone' THEN
    IF jsonb_typeof(p_patch -> 'phone') = 'null' THEN
      v_phone := NULL;
    ELSIF jsonb_typeof(p_patch -> 'phone') = 'string' THEN
      v_phone := nullif(btrim(p_patch ->> 'phone'), '');
      IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
        RAISE EXCEPTION 'phone must be in E.164 format' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'phone must be a string or null' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'preferred_language' THEN
    IF jsonb_typeof(p_patch -> 'preferred_language') = 'null' THEN
      v_preferred_language := NULL;
    ELSIF jsonb_typeof(p_patch -> 'preferred_language') = 'string' THEN
      v_preferred_language := nullif(btrim(p_patch ->> 'preferred_language'), '');
      IF v_preferred_language IS NOT NULL AND char_length(v_preferred_language) > 32 THEN
        RAISE EXCEPTION 'preferred_language must be <= 32 characters' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'preferred_language must be a string or null' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'availability' THEN
    IF jsonb_typeof(p_patch -> 'availability') <> 'array' THEN
      RAISE EXCEPTION 'availability must be an array' USING ERRCODE = '22023';
    END IF;
    SELECT coalesce(array_agg(x), '{}'::text[]) INTO v_raw_arr
    FROM jsonb_array_elements_text(p_patch -> 'availability') AS x;
    v_availability := private.normalize_supporter_text_array(v_raw_arr, 14);
  END IF;

  IF p_patch ? 'interests' THEN
    IF jsonb_typeof(p_patch -> 'interests') <> 'array' THEN
      RAISE EXCEPTION 'interests must be an array' USING ERRCODE = '22023';
    END IF;
    SELECT coalesce(array_agg(x), '{}'::text[]) INTO v_raw_arr
    FROM jsonb_array_elements_text(p_patch -> 'interests') AS x;
    v_interests := private.normalize_supporter_text_array(v_raw_arr, 20);
  END IF;

  IF p_patch ? 'preferred_contact_method' THEN
    IF jsonb_typeof(p_patch -> 'preferred_contact_method') = 'null' THEN
      v_preferred_contact_method := NULL;
    ELSIF jsonb_typeof(p_patch -> 'preferred_contact_method') = 'string' THEN
      v_preferred_contact_method := nullif(lower(btrim(p_patch ->> 'preferred_contact_method')), '');
      IF v_preferred_contact_method IS NOT NULL
         AND v_preferred_contact_method NOT IN ('email', 'phone', 'sms', 'any') THEN
        RAISE EXCEPTION 'Invalid preferred_contact_method' USING ERRCODE = '22023';
      END IF;
    ELSE
      RAISE EXCEPTION 'preferred_contact_method must be a string or null' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF p_patch ? 'reminders_opt_out' THEN
    IF jsonb_typeof(p_patch -> 'reminders_opt_out') <> 'boolean' THEN
      RAISE EXCEPTION 'reminders_opt_out must be a boolean' USING ERRCODE = '22023';
    END IF;
    v_reminders_opt_out := (p_patch ->> 'reminders_opt_out')::boolean;
  END IF;

  IF p_patch ? 'broadcast_opt_out' THEN
    IF jsonb_typeof(p_patch -> 'broadcast_opt_out') <> 'boolean' THEN
      RAISE EXCEPTION 'broadcast_opt_out must be a boolean' USING ERRCODE = '22023';
    END IF;
    v_broadcast_opt_out := (p_patch ->> 'broadcast_opt_out')::boolean;
  END IF;

  UPDATE public.people p
  SET first_name = v_first_name,
      last_name = v_last_name,
      phone = v_phone,
      -- Reset bad_phone ONLY when normalized E.164 phone actually changes to a non-null value
      bad_phone = CASE
        WHEN v_phone IS NOT NULL AND v_phone IS DISTINCT FROM p.phone THEN false
        ELSE p.bad_phone
      END,
      preferred_language = v_preferred_language,
      availability = v_availability,
      interests = v_interests,
      preferred_contact_method = v_preferred_contact_method,
      reminders_opt_out = v_reminders_opt_out,
      broadcast_opt_out = v_broadcast_opt_out,
      broadcast_opt_out_at = CASE
        WHEN v_broadcast_opt_out = false THEN NULL
        WHEN p.broadcast_opt_out = true THEN coalesce(p.broadcast_opt_out_at, now())
        ELSE now()
      END
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  RETURNING * INTO v_updated;

  -- PII-free audit log: updated field names only
  INSERT INTO public.audit_log (
    org_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_org_id,
    p_actor_user_id,
    'supporter.portal_profile_updated',
    'person',
    v_person_id,
    jsonb_build_object('fields', v_updated_fields)
  );

  RETURN jsonb_build_object(
    'id', v_updated.id,
    'first_name', v_updated.first_name,
    'last_name', v_updated.last_name,
    'email', v_updated.email,
    'phone', v_updated.phone,
    'preferred_language', v_updated.preferred_language,
    'availability', v_updated.availability,
    'interests', v_updated.interests,
    'preferred_contact_method', v_updated.preferred_contact_method,
    'reminders_opt_out', v_updated.reminders_opt_out,
    'broadcast_opt_out', v_updated.broadcast_opt_out,
    'created_at', v_updated.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_supporter_profile_from_portal(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supporter_profile_from_portal(uuid, uuid, jsonb)
  TO service_role;

-- 5.13 RPC 13: public.cancel_supporter_rsvp_from_portal
CREATE OR REPLACE FUNCTION public.cancel_supporter_rsvp_from_portal(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_rsvp_id uuid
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

  -- Locate shift_id first so we lock strictly in Global Lock Hierarchy: shifts -> people -> rsvps
  SELECT r.shift_id INTO v_shift_id
  FROM public.rsvps r
  WHERE r.id = p_rsvp_id
    AND r.org_id = p_org_id
    AND r.person_id = v_person_id;

  IF v_shift_id IS NULL THEN
    RAISE EXCEPTION 'RSVP not found' USING ERRCODE = 'P0002';
  END IF;

  -- 1. Lock shift
  SELECT * INTO v_shift
  FROM public.shifts s
  WHERE s.id = v_shift_id AND s.org_id = p_org_id
  FOR UPDATE;

  -- 2. Lock person
  PERFORM 1
  FROM public.people p
  WHERE p.id = v_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  -- 3. Lock RSVP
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

  -- Exact Stage 4 email_outbox payload shape for rsvp_cancelled (ICS CANCEL)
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

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_supporter_rsvp_from_portal(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_supporter_rsvp_from_portal(uuid, uuid, uuid)
  TO service_role;

-- 5.14 RPC 14: public.reschedule_supporter_rsvp_from_portal
CREATE OR REPLACE FUNCTION public.reschedule_supporter_rsvp_from_portal(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_rsvp_id uuid,
  p_target_shift_id uuid,
  p_manage_token_id uuid,
  p_manage_hash text,
  p_manage_key_ver smallint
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

  -- Global Lock Hierarchy: shifts (ORDER BY id ASC) -> people -> rsvps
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
    END IF;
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

  -- Exact Stage 4 email_outbox payload shape for rsvp_changed (ICS REQUEST + CANCEL)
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

  RETURN QUERY SELECT 'ok'::text, v_outbox_id, v_rsvp.id, v_new_rsvp_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_supporter_rsvp_from_portal(uuid, uuid, uuid, uuid, uuid, text, smallint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reschedule_supporter_rsvp_from_portal(uuid, uuid, uuid, uuid, uuid, text, smallint)
  TO service_role;
