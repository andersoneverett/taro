-- Batch C1.5 Migration: Supporter CRM Seams
-- (Attribution, Tags & Saved Segments, Structured Fields, Ownership/Pipeline,
--  Contactability, Finance-Isolated External IDs, Pledge Fulfillment & Reliability)
-- Governing spec: docs/batch-c1-5-crm-seams-spec.md (v1.1) & AGENTS.md

-- ---------------------------------------------------------------------------
-- 1. public.people additions, backfill, lean indexes & owner cleanup trigger
-- ---------------------------------------------------------------------------
ALTER TABLE public.people
  -- 1. Attribution & referral code
  ADD COLUMN source_code text CHECK (source_code IS NULL OR (length(trim(source_code)) BETWEEN 1 AND 64)),
  ADD COLUMN utm_source text CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  ADD COLUMN utm_medium text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  ADD COLUMN utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  ADD COLUMN referrer_person_id uuid,
  ADD COLUMN referral_code text CHECK (referral_code IS NULL OR referral_code ~ '^[a-z0-9]{8,24}$'),

  -- 3. Structured supporter fields (typed, normalized in RPCs)
  ADD COLUMN ward_precinct text CHECK (ward_precinct IS NULL OR char_length(ward_precinct) <= 64),
  ADD COLUMN preferred_language text CHECK (preferred_language IS NULL OR char_length(preferred_language) <= 32),
  ADD COLUMN skills text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 20),
  ADD COLUMN availability text[] NOT NULL DEFAULT '{}' CHECK (cardinality(availability) <= 14),
  ADD COLUMN interests text[] NOT NULL DEFAULT '{}' CHECK (cardinality(interests) <= 20),

  -- 4. Ownership, pipeline & next action (NO 'lapsed' stage — computed is_lapsed is sole source of truth)
  ADD COLUMN owner_person_id uuid,
  ADD COLUMN next_action_at date,
  ADD COLUMN pipeline_stage text NOT NULL DEFAULT 'prospect' CHECK (
    pipeline_stage IN ('prospect', 'active', 'leader', 'inactive')
  ),

  -- 5. Full contactability
  ADD COLUMN do_not_call boolean NOT NULL DEFAULT false,
  ADD COLUMN do_not_call_at timestamptz,
  ADD COLUMN do_not_contact boolean NOT NULL DEFAULT false,
  ADD COLUMN do_not_contact_at timestamptz,
  ADD COLUMN bad_email boolean NOT NULL DEFAULT false,
  ADD COLUMN bad_phone boolean NOT NULL DEFAULT false,
  ADD COLUMN preferred_contact_method text CHECK (
    preferred_contact_method IS NULL OR preferred_contact_method IN ('email', 'phone', 'sms', 'any')
  ),

  -- Constraints
  ADD CONSTRAINT people_dnc_call_ts_check CHECK (
    (do_not_call = false AND do_not_call_at IS NULL)
    OR (do_not_call = true AND do_not_call_at IS NOT NULL)
  ),
  ADD CONSTRAINT people_dnc_all_ts_check CHECK (
    (do_not_contact = false AND do_not_contact_at IS NULL)
    OR (do_not_contact = true AND do_not_contact_at IS NOT NULL)
  ),
  ADD CONSTRAINT people_no_self_referrer_check CHECK (referrer_person_id IS NULL OR referrer_person_id <> id),
  ADD CONSTRAINT people_referrer_org_fkey
    FOREIGN KEY (referrer_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (referrer_person_id),
  ADD CONSTRAINT people_owner_org_fkey
    FOREIGN KEY (owner_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (owner_person_id);

-- Backfill existing attended volunteers so they aren't mislabeled 'prospect'
UPDATE public.people p
SET pipeline_stage = 'active'
WHERE p.pipeline_stage = 'prospect'
  AND EXISTS (
    SELECT 1 FROM public.rsvps r
    WHERE r.org_id = p.org_id AND r.person_id = p.id AND r.status = 'attended'
  );

CREATE UNIQUE INDEX people_org_referral_code_idx
  ON public.people (org_id, referral_code)
  WHERE referral_code IS NOT NULL;

CREATE INDEX people_org_source_idx
  ON public.people (org_id, source_code)
  WHERE source_code IS NOT NULL;

CREATE INDEX people_org_owner_next_action_idx
  ON public.people (org_id, owner_person_id, next_action_at)
  WHERE owner_person_id IS NOT NULL;

CREATE INDEX people_skills_gin_idx ON public.people USING GIN (skills);
CREATE INDEX people_availability_gin_idx ON public.people USING GIN (availability);
CREATE INDEX people_interests_gin_idx ON public.people USING GIN (interests);

-- Staff-removal owner cleanup trigger
CREATE OR REPLACE FUNCTION private.clear_owner_on_membership_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.people p
  SET owner_person_id = NULL
  WHERE p.org_id = OLD.org_id
    AND p.owner_person_id IN (
      SELECT pa.person_id
      FROM public.person_accounts pa
      WHERE pa.org_id = OLD.org_id
        AND pa.user_id = OLD.user_id
    );
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.clear_owner_on_membership_delete()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_memberships_clear_supporter_owner
  AFTER DELETE ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION private.clear_owner_on_membership_delete();

-- ---------------------------------------------------------------------------
-- 2. public.rsvps additions (per-RSVP attribution)
-- ---------------------------------------------------------------------------
ALTER TABLE public.rsvps
  ADD COLUMN source_code text CHECK (source_code IS NULL OR (length(trim(source_code)) BETWEEN 1 AND 64)),
  ADD COLUMN utm_source text CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  ADD COLUMN utm_medium text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  ADD COLUMN utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  ADD COLUMN referrer_person_id uuid,
  ADD CONSTRAINT rsvps_referrer_org_fkey
    FOREIGN KEY (referrer_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (referrer_person_id);

CREATE INDEX rsvps_org_source_idx ON public.rsvps (org_id, source_code) WHERE source_code IS NOT NULL;
CREATE INDEX rsvps_org_referrer_idx ON public.rsvps (org_id, referrer_person_id) WHERE referrer_person_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. public.supporter_activities ordered fulfilled_on migration
-- ---------------------------------------------------------------------------
-- Step 1: Add nullable column
ALTER TABLE public.supporter_activities
  ADD COLUMN fulfilled_on date;

-- Step 2: Backfill existing completed donation_pledge rows safely (clamped to org_today)
UPDATE public.supporter_activities sa
SET fulfilled_on = LEAST(sa.occurred_on, (now() AT TIME ZONE o.timezone)::date)
FROM public.orgs o
WHERE o.id = sa.org_id
  AND sa.activity_type = 'donation_pledge'
  AND sa.status = 'completed'
  AND sa.fulfilled_on IS NULL;

-- Step 3: Add strict bidirectional lifecycle CHECK constraint
ALTER TABLE public.supporter_activities
  ADD CONSTRAINT supporter_activities_fulfilled_on_check CHECK (
    (
      activity_type = 'donation_pledge'
      AND (
        (status = 'completed' AND fulfilled_on IS NOT NULL)
        OR (status IN ('planned', 'cancelled') AND fulfilled_on IS NULL)
      )
    )
    OR (activity_type <> 'donation_pledge' AND fulfilled_on IS NULL)
  );

-- ---------------------------------------------------------------------------
-- 4. New table: public.person_external_ids (finance-isolated)
-- ---------------------------------------------------------------------------
CREATE TABLE public.person_external_ids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  system text NOT NULL CHECK (system IN ('van', 'actblue', 'action_network', 'ngp')),
  external_id text NOT NULL CHECK (
    external_id = btrim(external_id)
    AND length(external_id) BETWEEN 1 AND 64
  ),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT person_external_ids_org_person_system_key UNIQUE (org_id, person_id, system),
  CONSTRAINT person_external_ids_org_system_external_key UNIQUE (org_id, system, external_id),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE TRIGGER trg_person_external_ids_updated_at
  BEFORE UPDATE ON public.person_external_ids
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.person_external_ids ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_external_ids FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.person_external_ids TO authenticated;
GRANT ALL ON public.person_external_ids TO service_role;

CREATE POLICY person_external_ids_select_authenticated
  ON public.person_external_ids
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (
      private.user_org_role(org_id) = 'organizer'
      AND system IN ('van', 'action_network')
    )
  );

-- ---------------------------------------------------------------------------
-- 5. New tables: supporter_tags, person_tags, saved_segments
-- ---------------------------------------------------------------------------
CREATE TABLE public.supporter_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND length(slug) <= 48),
  color text NOT NULL DEFAULT '#5B3E8C' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supporter_tags_org_slug_key UNIQUE (org_id, slug),
  CONSTRAINT supporter_tags_id_org_key UNIQUE (id, org_id)
);

CREATE TABLE public.person_tags (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, person_id, tag_id),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id, org_id) REFERENCES public.supporter_tags(id, org_id) ON DELETE CASCADE
);

CREATE INDEX person_tags_org_tag_idx ON public.person_tags (org_id, tag_id, person_id);

CREATE TABLE public.saved_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 400),
  filter_spec jsonb NOT NULL CHECK (jsonb_typeof(filter_spec) = 'object'),
  requires_financial_access boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_segments_id_org_key UNIQUE (id, org_id),
  CONSTRAINT saved_segments_financial_consistency_check CHECK (
    coalesce(filter_spec ->> 'activity_type', '') <> 'donation_pledge'
    OR requires_financial_access = true
  )
);

-- Expression-based unique index (valid PostgreSQL syntax, outside CREATE TABLE)
CREATE UNIQUE INDEX saved_segments_org_name_idx
  ON public.saved_segments (org_id, lower(name));

CREATE INDEX saved_segments_org_idx ON public.saved_segments (org_id, created_at DESC);

CREATE TRIGGER trg_saved_segments_updated_at
  BEFORE UPDATE ON public.saved_segments
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.supporter_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supporter_tags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.supporter_tags TO authenticated;
GRANT ALL ON public.supporter_tags TO service_role;

CREATE POLICY supporter_tags_select_authenticated
  ON public.supporter_tags
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

ALTER TABLE public.person_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_tags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.person_tags TO authenticated;
GRANT ALL ON public.person_tags TO service_role;

CREATE POLICY person_tags_select_authenticated
  ON public.person_tags
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

ALTER TABLE public.saved_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.saved_segments FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.saved_segments TO authenticated;
GRANT ALL ON public.saved_segments TO service_role;

CREATE POLICY saved_segments_select_authenticated
  ON public.saved_segments
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (
      private.user_org_role(org_id) = 'organizer'
      AND requires_financial_access = false
      AND coalesce(filter_spec ->> 'activity_type', '') <> 'donation_pledge'
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Private helper functions (normalization, segment validation & evaluator)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.normalize_supporter_text_array(
  p_arr text[],
  p_max_len integer
)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_elem text;
  v_norm text;
  v_result text[] := '{}'::text[];
BEGIN
  IF p_arr IS NULL OR cardinality(p_arr) = 0 THEN
    RETURN '{}'::text[];
  END IF;

  FOREACH v_elem IN ARRAY p_arr
  LOOP
    IF v_elem IS NULL THEN
      RAISE EXCEPTION 'Array entries cannot be null' USING ERRCODE = '22023';
    END IF;
    v_norm := lower(btrim(v_elem));
    IF char_length(v_norm) < 1 OR char_length(v_norm) > 40 THEN
      RAISE EXCEPTION 'Each entry must be between 1 and 40 characters' USING ERRCODE = '22023';
    END IF;
    IF NOT (v_norm = ANY(v_result)) THEN
      v_result := array_append(v_result, v_norm);
    END IF;
  END LOOP;

  IF cardinality(v_result) > p_max_len THEN
    RAISE EXCEPTION 'Too many entries (max %)', p_max_len USING ERRCODE = '22023';
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION private.normalize_supporter_text_array(text[], integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.normalize_supporter_text_array(text[], integer)
  TO service_role;

CREATE OR REPLACE FUNCTION private.validate_segment_filter_spec(
  p_filter_spec jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_key text;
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
    'contactable_channel'
  ];
  v_val jsonb;
  v_tag_item jsonb;
  v_str text;
  v_num numeric;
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

  -- Extract validated fields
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

      -- Fail closed if any tag_id is missing or belongs to another org.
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
    -- Fail closed if owner_person_id does not belong to p_org_id.
    IF NOT EXISTS (
      SELECT 1
      FROM public.people op
      WHERE op.id = v_owner_person_id
        AND op.org_id = p_org_id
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

  RETURN QUERY
  WITH rsvp_agg AS (
    SELECT
      r.person_id,
      bool_or(r.status IN ('confirmed', 'attended')) AS is_volunteer,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'attended')::int AS attended_count,
      count(DISTINCT r.shift_id) FILTER (WHERE r.status = 'no_show')::int AS no_show_count,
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
      ) AS max_rsvp_engaged_on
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
      ) AS max_activity_engaged_on
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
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
  )
  SELECT p.id AS person_id
  FROM public.people p
  LEFT JOIN public.email_suppressions es ON es.email = p.email
  LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
  LEFT JOIN activity_agg aa ON aa.person_id = p.id
  LEFT JOIN account_agg acc ON acc.person_id = p.id
  LEFT JOIN tag_agg ta ON ta.person_id = p.id
  WHERE p.org_id = p_org_id
    AND (coalesce(p_include_dnc, false) OR p.do_not_contact = false)
    AND (v_tag_count = 0 OR coalesce(ta.matched_tags, 0) = v_tag_count)
    AND (v_source_code IS NULL OR p.source_code = v_source_code)
    AND (v_pipeline_stage IS NULL OR p.pipeline_stage = v_pipeline_stage)
    AND (v_owner_person_id IS NULL OR p.owner_person_id = v_owner_person_id)
    AND (v_ward_precinct IS NULL OR p.ward_precinct = v_ward_precinct)
    AND (v_preferred_language IS NULL OR p.preferred_language = v_preferred_language)
    AND (v_skill IS NULL OR v_skill = ANY(p.skills))
    AND (v_availability IS NULL OR v_availability = ANY(p.availability))
    AND (v_interest IS NULL OR v_interest = ANY(p.interests))
    AND (NOT v_repeat_only OR coalesce(ra.attended_count, 0) >= 2)
    AND (
      v_min_show_rate IS NULL
      OR (
        (coalesce(ra.attended_count, 0) + coalesce(ra.no_show_count, 0)) >= 3
        AND round(
          coalesce(ra.attended_count, 0)::numeric
          / (coalesce(ra.attended_count, 0) + coalesce(ra.no_show_count, 0)),
          4
        ) >= v_min_show_rate
      )
    )
    AND (
      v_contactable_channel = 'any'
      OR coalesce(p_include_dnc, false)
      OR (
        v_contactable_channel = 'email'
        AND p.do_not_contact = false
        AND p.bad_email = false
        AND p.reminders_opt_out = false
        AND es.email IS NULL
      )
      OR (
        v_contactable_channel = 'phone'
        AND p.do_not_contact = false
        AND p.do_not_call = false
        AND p.bad_phone = false
        AND p.phone IS NOT NULL
        AND btrim(p.phone) <> ''
      )
    )
    AND (
      v_activity_type IN ('', 'all')
      OR (v_activity_type = 'volunteer' AND coalesce(ra.is_volunteer, false))
      OR (v_activity_type = 'attended' AND coalesce(ra.attended_count, 0) >= 1)
      OR (v_activity_type = 'yard_sign' AND coalesce(aa.is_yard_sign_host, false))
      OR (v_activity_type = 'house_party' AND coalesce(aa.is_house_party_host, false))
      OR (v_activity_type = 'endorsement' AND coalesce(aa.is_endorsement, false))
      OR (v_activity_type = 'donation_pledge' AND coalesce(aa.is_pledged_donor, false))
      OR (v_activity_type = 'portal' AND acc.person_id IS NOT NULL)
      OR (
        v_activity_type = 'lapsed'
        AND (coalesce(p_include_dnc, false) OR p.do_not_contact = false)
        AND (NOT coalesce(ra.has_upcoming_confirmed_rsvp, false))
        AND GREATEST(
          (p.created_at AT TIME ZONE v_org_tz)::date,
          coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
          coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
        ) < (v_today - v_lapsed_days)
      )
    );
END;
$$;

REVOKE ALL ON FUNCTION private.segment_matching_people(uuid, jsonb, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.segment_matching_people(uuid, jsonb, boolean, boolean)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Explicit DROP FUNCTION for all 6 modified Batch C1 RPC signatures
-- ---------------------------------------------------------------------------
DROP FUNCTION public.create_supporter_person(uuid, uuid, text, uuid, text, text, text, text, text, text, smallint);
DROP FUNCTION public.update_supporter_person(uuid, uuid, text, uuid, text, text, text, text);
DROP FUNCTION public.create_supporter_activity(uuid, uuid, text, uuid, text, text, date, text, text, integer, text);
DROP FUNCTION public.update_supporter_activity(uuid, uuid, text, uuid, uuid, text, date, text, text, integer, text, text);
DROP FUNCTION public.get_org_supporter_summary(uuid, uuid, text, integer);
DROP FUNCTION public.list_org_supporters(uuid, uuid, text, text, text, integer, integer, integer);

-- ---------------------------------------------------------------------------
-- 8. Recreated / updated existing RPCs (service_role only)
-- ---------------------------------------------------------------------------

-- 8.1 create_or_update_rsvp (exact Stage 4 10-arg signature, reads attribution from p_person_input)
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

  -- Resolve referral_code strictly inside p_org_id; silently null on miss or self-referral.
  IF v_referral_code IS NOT NULL THEN
    SELECT rp.id INTO v_referrer_person_id
    FROM public.people rp
    WHERE rp.org_id = p_org_id
      AND rp.referral_code = v_referral_code;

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

-- 8.2 claim_due_reminders (adds p.do_not_contact = false AND p.bad_email = false)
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
      ON o.id = rs.org_id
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
      AND p.do_not_contact = false
      AND p.bad_email = false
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
        AND p.do_not_contact = false
        AND p.bad_email = false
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
      org_id, rsvp_id, shift_starts_at, channel, kind,
      status, attempt_count, claim_expires_at, claimed_at
    )
    SELECT
      fc.org_id, fc.rsvp_id, fc.shift_starts_at, fc.channel, fc.kind,
      'claimed', 1, v_now + interval '5 minutes', v_now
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

-- 8.3 claim_due_followups (adds p.do_not_contact = false AND p.bad_email = false)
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
  WITH deletable AS (
    SELECT fs.id
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r ON r.id = fs.rsvp_id AND r.org_id = fs.org_id
    INNER JOIN public.shifts s ON s.id = r.shift_id AND s.event_id = r.event_id AND s.org_id = r.org_id
    INNER JOIN public.events e ON e.id = r.event_id AND e.org_id = r.org_id
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND fs.payload_frozen_at IS NULL
      AND (r.status = 'confirmed' OR s.status <> 'active' OR e.status <> 'published')
    FOR UPDATE OF fs SKIP LOCKED
  )
  DELETE FROM public.followup_sends fs
  USING deletable d
  WHERE fs.id = d.id;

  WITH stale AS (
    SELECT fs.id
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r ON r.id = fs.rsvp_id AND r.org_id = fs.org_id
    INNER JOIN public.shifts s ON s.id = r.shift_id AND s.event_id = r.event_id AND s.org_id = r.org_id
    INNER JOIN public.people p ON p.id = fs.person_id AND p.org_id = fs.org_id
    WHERE (
      fs.status = 'failed'
      OR (fs.status = 'claimed' AND fs.claim_expires_at <= v_now)
    )
      AND fs.attempt_count < 3
      AND (
        r.status = 'cancelled'
        OR p.reminders_opt_out = true
        OR p.do_not_contact = true
        OR p.bad_email = true
        OR EXISTS (
          SELECT 1 FROM public.email_suppressions es WHERE es.email = lower(p.email)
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

  RETURN QUERY
  WITH reclaim_candidates AS (
    SELECT fs.id, r.status AS rsvp_status
    FROM public.followup_sends fs
    INNER JOIN public.rsvps r ON r.id = fs.rsvp_id AND r.org_id = fs.org_id
    INNER JOIN public.shifts s ON s.id = r.shift_id AND s.event_id = r.event_id AND s.org_id = r.org_id
    INNER JOIN public.events e ON e.id = r.event_id AND e.org_id = r.org_id
    INNER JOIN public.orgs o ON o.id = fs.org_id
    INNER JOIN public.org_private_settings ops ON ops.org_id = fs.org_id
    INNER JOIN public.people p ON p.id = fs.person_id AND p.org_id = fs.org_id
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
      AND p.do_not_contact = false
      AND p.bad_email = false
      AND NOT EXISTS (
        SELECT 1 FROM public.email_suppressions es WHERE es.email = lower(p.email)
      )
      AND (
        fs.payload_frozen_at IS NOT NULL
        OR r.status = 'attended'
        OR NOT EXISTS (
          SELECT 1
          FROM public.rsvps r2
          INNER JOIN public.shifts s2 ON s2.id = r2.shift_id AND s2.event_id = r2.event_id AND s2.org_id = r2.org_id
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
          CASE WHEN rc.rsvp_status = 'attended' THEN 'post_shift_thanks' ELSE 'missed_shift_reengage' END
        ELSE fs.kind
      END
  FROM reclaim_candidates rc
  WHERE fs.id = rc.id
  RETURNING
    fs.id, fs.org_id, fs.rsvp_id, fs.person_id, fs.event_id,
    fs.shift_local_date, fs.kind, fs.attempt_count, fs.claim_expires_at,
    fs.rendered_payload, fs.payload_frozen_at;

  GET DIAGNOSTICS v_reclaimed = ROW_COUNT;
  v_remaining := v_limit - v_reclaimed;

  IF v_remaining > 0 THEN
    RETURN QUERY
    WITH deduped_candidates AS (
      SELECT DISTINCT ON (
        r.org_id, r.person_id, r.event_id, (s.starts_at AT TIME ZONE o.timezone)::date
      )
        r.org_id,
        r.id AS rsvp_id,
        r.person_id,
        r.event_id,
        (s.starts_at AT TIME ZONE o.timezone)::date AS shift_local_date,
        CASE WHEN r.status = 'attended' THEN 'post_shift_thanks'::text ELSE 'missed_shift_reengage'::text END AS kind,
        s.ends_at
      FROM public.rsvps r
      INNER JOIN public.shifts s ON s.id = r.shift_id AND s.event_id = r.event_id AND s.org_id = r.org_id
      INNER JOIN public.events e ON e.id = r.event_id AND e.org_id = r.org_id
      INNER JOIN public.orgs o ON o.id = r.org_id
      INNER JOIN public.org_private_settings ops ON ops.org_id = r.org_id
      INNER JOIN public.people p ON p.id = r.person_id AND p.org_id = r.org_id
      WHERE o.status = 'active'
        AND ops.post_shift_followups_enabled = true
        AND e.status = 'published'
        AND s.status = 'active'
        AND s.ends_at <= v_now - interval '1 hour'
        AND s.ends_at >= v_now - interval '72 hours'
        AND r.status IN ('attended', 'no_show')
        AND r.updated_at <= v_now - interval '30 minutes'
        AND p.reminders_opt_out = false
        AND p.do_not_contact = false
        AND p.bad_email = false
        AND NOT EXISTS (
          SELECT 1 FROM public.email_suppressions es WHERE es.email = lower(p.email)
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
            INNER JOIN public.shifts s2 ON s2.id = r2.shift_id AND s2.event_id = r2.event_id AND s2.org_id = r2.org_id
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
        r.org_id, r.person_id, r.event_id,
        (s.starts_at AT TIME ZONE o.timezone)::date,
        CASE WHEN r.status = 'attended' THEN 0 ELSE 1 END,
        s.ends_at ASC, r.id ASC
    ),
    fresh_candidates AS (
      SELECT *
      FROM deduped_candidates dc
      ORDER BY dc.ends_at ASC, dc.rsvp_id ASC
      LIMIT v_remaining
    )
    INSERT INTO public.followup_sends AS fs (
      org_id, rsvp_id, person_id, event_id, shift_local_date,
      channel, kind, status, attempt_count, claim_expires_at, claimed_at
    )
    SELECT
      fc.org_id, fc.rsvp_id, fc.person_id, fc.event_id, fc.shift_local_date,
      'email', fc.kind, 'claimed', 1, v_now + interval '5 minutes', v_now
    FROM fresh_candidates fc
    ON CONFLICT ON CONSTRAINT followup_sends_dedupe_key DO NOTHING
    RETURNING
      fs.id, fs.org_id, fs.rsvp_id, fs.person_id, fs.event_id,
      fs.shift_local_date, fs.kind, fs.attempt_count, fs.claim_expires_at,
      fs.rendered_payload, fs.payload_frozen_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_followups(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_followups(integer) TO service_role;

-- 8.4 create_supporter_person (extended with defaulted C1.5 params)
CREATE OR REPLACE FUNCTION public.create_supporter_person(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_first_name text,
  p_last_name text,
  p_email text,
  p_phone text,
  p_notes text,
  p_unsub_hash text,
  p_unsub_key_ver smallint,
  p_source_code text DEFAULT NULL,
  p_utm_source text DEFAULT NULL,
  p_utm_medium text DEFAULT NULL,
  p_utm_campaign text DEFAULT NULL,
  p_referrer_person_id uuid DEFAULT NULL,
  p_ward_precinct text DEFAULT NULL,
  p_preferred_language text DEFAULT NULL,
  p_skills text[] DEFAULT NULL,
  p_availability text[] DEFAULT NULL,
  p_interests text[] DEFAULT NULL,
  p_owner_person_id uuid DEFAULT NULL,
  p_next_action_at date DEFAULT NULL,
  p_pipeline_stage text DEFAULT 'prospect',
  p_do_not_call boolean DEFAULT false,
  p_do_not_contact boolean DEFAULT false,
  p_bad_email boolean DEFAULT false,
  p_bad_phone boolean DEFAULT false,
  p_preferred_contact_method text DEFAULT NULL
)
RETURNS public.people
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_first_name text;
  v_last_name text;
  v_email text;
  v_phone text;
  v_notes text;
  v_skills text[];
  v_availability text[];
  v_interests text[];
  v_source_code text;
  v_utm_source text;
  v_utm_medium text;
  v_utm_campaign text;
  v_ward_precinct text;
  v_preferred_language text;
  v_pipeline_stage text;
  v_dnc_call boolean := coalesce(p_do_not_call, false);
  v_dnc_all boolean := coalesce(p_do_not_contact, false);
  v_person public.people;
BEGIN
  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer'
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to create supporters' USING ERRCODE = '42501';
  END IF;

  v_first_name := btrim(coalesce(p_first_name, ''));
  v_last_name := btrim(coalesce(p_last_name, ''));
  v_email := lower(btrim(coalesce(p_email, '')));
  v_phone := nullif(btrim(coalesce(p_phone, '')), '');
  v_notes := coalesce(p_notes, '');

  IF v_first_name = '' OR v_last_name = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required' USING ERRCODE = '22023';
  END IF;
  IF p_person_id IS NULL OR coalesce(btrim(p_unsub_hash), '') = '' OR p_unsub_key_ver IS NULL THEN
    RAISE EXCEPTION 'person_id, unsubscribe hash, and key version are required' USING ERRCODE = '22023';
  END IF;

  v_skills := private.normalize_supporter_text_array(p_skills, 20);
  v_availability := private.normalize_supporter_text_array(p_availability, 14);
  v_interests := private.normalize_supporter_text_array(p_interests, 20);
  v_source_code := nullif(btrim(coalesce(p_source_code, '')), '');
  v_utm_source := nullif(btrim(coalesce(p_utm_source, '')), '');
  v_utm_medium := nullif(btrim(coalesce(p_utm_medium, '')), '');
  v_utm_campaign := nullif(btrim(coalesce(p_utm_campaign, '')), '');
  v_ward_precinct := nullif(btrim(coalesce(p_ward_precinct, '')), '');
  v_preferred_language := nullif(btrim(coalesce(p_preferred_language, '')), '');
  v_pipeline_stage := coalesce(nullif(btrim(coalesce(p_pipeline_stage, '')), ''), 'prospect');

  IF p_referrer_person_id IS NOT NULL THEN
    IF p_referrer_person_id = p_person_id THEN
      RAISE EXCEPTION 'A supporter cannot refer themselves' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.people rp WHERE rp.id = p_referrer_person_id AND rp.org_id = p_org_id
    ) THEN
      RAISE EXCEPTION 'Referrer not found in organization' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_owner_person_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.person_accounts pa
      INNER JOIN public.memberships m
        ON m.org_id = pa.org_id
       AND m.user_id = pa.user_id
      WHERE pa.org_id = p_org_id
        AND pa.person_id = p_owner_person_id
    ) THEN
      RAISE EXCEPTION 'owner_person_id must be linked to an active staff member in this organization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  INSERT INTO public.people (
    id, org_id, first_name, last_name, email, phone, notes,
    unsubscribe_token_hash, unsubscribe_key_version,
    source_code, utm_source, utm_medium, utm_campaign, referrer_person_id,
    ward_precinct, preferred_language, skills, availability, interests,
    owner_person_id, next_action_at, pipeline_stage,
    do_not_call, do_not_call_at, do_not_contact, do_not_contact_at,
    bad_email, bad_phone, preferred_contact_method
  ) VALUES (
    p_person_id, p_org_id, v_first_name, v_last_name, v_email, v_phone, v_notes,
    p_unsub_hash, p_unsub_key_ver,
    v_source_code, v_utm_source, v_utm_medium, v_utm_campaign, p_referrer_person_id,
    v_ward_precinct, v_preferred_language, v_skills, v_availability, v_interests,
    p_owner_person_id, p_next_action_at, v_pipeline_stage,
    v_dnc_call, CASE WHEN v_dnc_call THEN now() ELSE NULL END,
    v_dnc_all, CASE WHEN v_dnc_all THEN now() ELSE NULL END,
    coalesce(p_bad_email, false), coalesce(p_bad_phone, false), p_preferred_contact_method
  )
  RETURNING * INTO v_person;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (p_org_id, p_actor_user_id, 'supporter.created', 'person', v_person.id, jsonb_build_object('source', 'crm'));

  RETURN v_person;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text, text, text, smallint,
  text, text, text, text, uuid, text, text, text[], text[], text[],
  uuid, date, text, boolean, boolean, boolean, boolean, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text, text, text, smallint,
  text, text, text, text, uuid, text, text, text[], text[], text[],
  uuid, date, text, boolean, boolean, boolean, boolean, text
) TO service_role;

-- 8.5 update_supporter_person (extended with defaulted C1.5 params & admin-only DNC clear)
CREATE OR REPLACE FUNCTION public.update_supporter_person(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_first_name text,
  p_last_name text,
  p_phone text,
  p_notes text,
  p_ward_precinct text DEFAULT NULL,
  p_clear_ward_precinct boolean DEFAULT false,
  p_preferred_language text DEFAULT NULL,
  p_clear_preferred_language boolean DEFAULT false,
  p_skills text[] DEFAULT NULL,
  p_availability text[] DEFAULT NULL,
  p_interests text[] DEFAULT NULL,
  p_owner_person_id uuid DEFAULT NULL,
  p_clear_owner boolean DEFAULT false,
  p_next_action_at date DEFAULT NULL,
  p_clear_next_action boolean DEFAULT false,
  p_pipeline_stage text DEFAULT NULL,
  p_do_not_call boolean DEFAULT NULL,
  p_do_not_contact boolean DEFAULT NULL,
  p_bad_email boolean DEFAULT NULL,
  p_bad_phone boolean DEFAULT NULL,
  p_preferred_contact_method text DEFAULT NULL,
  p_clear_preferred_contact_method boolean DEFAULT false
)
RETURNS public.people
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_existing public.people;
  v_first_name text;
  v_last_name text;
  v_phone text;
  v_notes text;
  v_next_dnc_call boolean;
  v_next_dnc_all boolean;
  v_next_bad_email boolean;
  v_next_bad_phone boolean;
  v_next_skills text[];
  v_next_availability text[];
  v_next_interests text[];
  v_next_owner uuid;
  v_next_action date;
  v_next_stage text;
  v_next_ward text;
  v_next_lang text;
  v_next_pref_method text;
  v_person public.people;
  v_contactability_changed boolean := false;
BEGIN
  SELECT o.status INTO v_org_status
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer'
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to update supporters' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.people p
  WHERE p.id = p_person_id
    AND p.org_id = p_org_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  v_first_name := btrim(coalesce(p_first_name, ''));
  v_last_name := btrim(coalesce(p_last_name, ''));
  v_phone := nullif(btrim(coalesce(p_phone, '')), '');
  v_notes := coalesce(p_notes, '');

  IF v_first_name = '' OR v_last_name = '' THEN
    RAISE EXCEPTION 'first_name and last_name are required' USING ERRCODE = '22023';
  END IF;

  v_next_dnc_call := coalesce(p_do_not_call, v_existing.do_not_call);
  v_next_dnc_all := coalesce(p_do_not_contact, v_existing.do_not_contact);
  v_next_bad_email := coalesce(p_bad_email, v_existing.bad_email);

  -- Clearing do_not_call or do_not_contact (true -> false) is admin (aal2)-only.
  IF (v_existing.do_not_call = true AND v_next_dnc_call = false)
     OR (v_existing.do_not_contact = true AND v_next_dnc_all = false) THEN
    IF v_role IS DISTINCT FROM 'admin' OR coalesce(p_actor_aal, '') <> 'aal2' THEN
      RAISE EXCEPTION 'Admin with MFA (aal2) required to clear do_not_call or do_not_contact'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Updating phone to a new non-null value resets bad_phone = false automatically.
  IF p_bad_phone IS NOT NULL THEN
    v_next_bad_phone := p_bad_phone;
  ELSIF v_phone IS NOT NULL AND v_phone IS DISTINCT FROM v_existing.phone THEN
    v_next_bad_phone := false;
  ELSE
    v_next_bad_phone := v_existing.bad_phone;
  END IF;

  v_contactability_changed := (
    v_next_dnc_call IS DISTINCT FROM v_existing.do_not_call
    OR v_next_dnc_all IS DISTINCT FROM v_existing.do_not_contact
    OR v_next_bad_email IS DISTINCT FROM v_existing.bad_email
    OR v_next_bad_phone IS DISTINCT FROM v_existing.bad_phone
  );

  v_next_skills := CASE
    WHEN p_skills IS NULL THEN v_existing.skills
    ELSE private.normalize_supporter_text_array(p_skills, 20)
  END;
  v_next_availability := CASE
    WHEN p_availability IS NULL THEN v_existing.availability
    ELSE private.normalize_supporter_text_array(p_availability, 14)
  END;
  v_next_interests := CASE
    WHEN p_interests IS NULL THEN v_existing.interests
    ELSE private.normalize_supporter_text_array(p_interests, 20)
  END;

  IF p_clear_owner THEN
    v_next_owner := NULL;
  ELSIF p_owner_person_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.person_accounts pa
      INNER JOIN public.memberships m
        ON m.org_id = pa.org_id
       AND m.user_id = pa.user_id
      WHERE pa.org_id = p_org_id
        AND pa.person_id = p_owner_person_id
    ) THEN
      RAISE EXCEPTION 'owner_person_id must be linked to an active staff member in this organization'
        USING ERRCODE = '23514';
    END IF;
    v_next_owner := p_owner_person_id;
  ELSE
    v_next_owner := v_existing.owner_person_id;
  END IF;

  v_next_action := CASE
    WHEN p_clear_next_action THEN NULL
    WHEN p_next_action_at IS NOT NULL THEN p_next_action_at
    ELSE v_existing.next_action_at
  END;
  v_next_stage := coalesce(nullif(btrim(coalesce(p_pipeline_stage, '')), ''), v_existing.pipeline_stage);
  v_next_ward := CASE
    WHEN p_clear_ward_precinct THEN NULL
    WHEN p_ward_precinct IS NOT NULL THEN nullif(btrim(p_ward_precinct), '')
    ELSE v_existing.ward_precinct
  END;
  v_next_lang := CASE
    WHEN p_clear_preferred_language THEN NULL
    WHEN p_preferred_language IS NOT NULL THEN nullif(btrim(p_preferred_language), '')
    ELSE v_existing.preferred_language
  END;
  v_next_pref_method := CASE
    WHEN p_clear_preferred_contact_method THEN NULL
    WHEN p_preferred_contact_method IS NOT NULL THEN p_preferred_contact_method
    ELSE v_existing.preferred_contact_method
  END;

  UPDATE public.people p
  SET first_name = v_first_name,
      last_name = v_last_name,
      phone = v_phone,
      notes = v_notes,
      ward_precinct = v_next_ward,
      preferred_language = v_next_lang,
      skills = v_next_skills,
      availability = v_next_availability,
      interests = v_next_interests,
      owner_person_id = v_next_owner,
      next_action_at = v_next_action,
      pipeline_stage = v_next_stage,
      do_not_call = v_next_dnc_call,
      do_not_call_at = CASE
        WHEN v_next_dnc_call = false THEN NULL
        WHEN v_existing.do_not_call = true THEN v_existing.do_not_call_at
        ELSE now()
      END,
      do_not_contact = v_next_dnc_all,
      do_not_contact_at = CASE
        WHEN v_next_dnc_all = false THEN NULL
        WHEN v_existing.do_not_contact = true THEN v_existing.do_not_contact_at
        ELSE now()
      END,
      bad_email = v_next_bad_email,
      bad_phone = v_next_bad_phone,
      preferred_contact_method = v_next_pref_method
  WHERE p.id = p_person_id
    AND p.org_id = p_org_id
  RETURNING * INTO v_person;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (p_org_id, p_actor_user_id, 'supporter.updated', 'person', v_person.id, '{}'::jsonb);

  IF v_contactability_changed THEN
    INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
    VALUES (
      p_org_id,
      p_actor_user_id,
      'supporter.contactability_updated',
      'person',
      v_person.id,
      jsonb_build_object(
        'do_not_call', v_next_dnc_call,
        'do_not_contact', v_next_dnc_all,
        'bad_email', v_next_bad_email,
        'bad_phone', v_next_bad_phone
      )
    );
  END IF;

  RETURN v_person;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text,
  text, boolean, text, boolean, text[], text[], text[],
  uuid, boolean, date, boolean, text, boolean, boolean, boolean, boolean, text, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text,
  text, boolean, text, boolean, text[], text[], text[],
  uuid, boolean, date, boolean, text, boolean, boolean, boolean, boolean, text, boolean
) TO service_role;

-- 8.6 create_supporter_activity (adds p_fulfilled_on date DEFAULT NULL)
CREATE OR REPLACE FUNCTION public.create_supporter_activity(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_activity_type text,
  p_status text,
  p_occurred_on date,
  p_title text,
  p_notes text,
  p_amount_cents integer,
  p_visibility text DEFAULT 'staff_only',
  p_fulfilled_on date DEFAULT NULL
)
RETURNS public.supporter_activities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_org_tz text;
  v_today date;
  v_role text;
  v_can_call_time boolean;
  v_status text;
  v_visibility text;
  v_fulfilled_on date;
  v_actor_person_id uuid;
  v_activity public.supporter_activities;
BEGIN
  SELECT o.status, o.timezone INTO v_org_status, v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer'
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to create activities' USING ERRCODE = '42501';
  END IF;

  IF p_activity_type = 'donation_pledge' THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for donation_pledge'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.people p WHERE p.id = p_person_id AND p.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  v_today := (now() AT TIME ZONE v_org_tz)::date;
  v_status := coalesce(p_status, 'completed');
  v_visibility := coalesce(p_visibility, 'staff_only');

  IF v_status = 'completed' AND p_occurred_on > v_today THEN
    RAISE EXCEPTION 'Completed activities cannot have a future occurred_on date'
      USING ERRCODE = '23514';
  END IF;

  IF p_activity_type = 'donation_pledge' THEN
    IF v_status = 'completed' THEN
      v_fulfilled_on := coalesce(p_fulfilled_on, p_occurred_on);
      IF v_fulfilled_on > v_today THEN
        RAISE EXCEPTION 'fulfilled_on cannot be in the future' USING ERRCODE = '23514';
      END IF;
    ELSE
      v_fulfilled_on := NULL;
    END IF;
  ELSE
    IF p_fulfilled_on IS NOT NULL THEN
      RAISE EXCEPTION 'Only donation_pledge activities may set fulfilled_on' USING ERRCODE = '23514';
    END IF;
    v_fulfilled_on := NULL;
  END IF;

  SELECT pa.person_id INTO v_actor_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id;

  INSERT INTO public.supporter_activities (
    org_id, person_id, activity_type, status, occurred_on, title,
    notes, amount_cents, visibility, fulfilled_on, created_by, created_by_person_id
  ) VALUES (
    p_org_id, p_person_id, p_activity_type, v_status, p_occurred_on, btrim(coalesce(p_title, '')),
    coalesce(p_notes, ''), p_amount_cents, v_visibility, v_fulfilled_on, p_actor_user_id, v_actor_person_id
  )
  RETURNING * INTO v_activity;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'supporter_activity.created', 'supporter_activity', v_activity.id,
    jsonb_build_object(
      'person_id', p_person_id,
      'activity_type', v_activity.activity_type,
      'status', v_activity.status,
      'visibility', v_activity.visibility,
      'fulfilled_on', v_activity.fulfilled_on
    )
  );

  RETURN v_activity;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supporter_activity(
  uuid, uuid, text, uuid, text, text, date, text, text, integer, text, date
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supporter_activity(
  uuid, uuid, text, uuid, text, text, date, text, text, integer, text, date
) TO service_role;

-- 8.7 update_supporter_activity (adds p_fulfilled_on date DEFAULT NULL)
CREATE OR REPLACE FUNCTION public.update_supporter_activity(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_activity_id uuid,
  p_person_id uuid,
  p_status text,
  p_occurred_on date,
  p_title text,
  p_notes text,
  p_amount_cents integer,
  p_visibility text,
  p_activity_type text DEFAULT NULL,
  p_fulfilled_on date DEFAULT NULL
)
RETURNS public.supporter_activities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_org_tz text;
  v_today date;
  v_role text;
  v_can_call_time boolean;
  v_fulfilled_on date;
  v_existing public.supporter_activities;
  v_updated public.supporter_activities;
BEGIN
  SELECT o.status, o.timezone INTO v_org_status, v_org_tz
  FROM public.orgs o
  WHERE o.id = p_org_id;

  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer'
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to update activities' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.supporter_activities sa
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Activity not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing.activity_type = 'donation_pledge'
     OR coalesce(p_activity_type, '') = 'donation_pledge' THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for donation_pledge'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_activity_type IS NOT NULL AND p_activity_type <> v_existing.activity_type THEN
    RAISE EXCEPTION 'activity_type cannot be changed after creation'
      USING ERRCODE = '23514';
  END IF;

  v_today := (now() AT TIME ZONE v_org_tz)::date;

  IF p_status = 'completed' AND p_occurred_on > v_today THEN
    RAISE EXCEPTION 'Completed activities cannot have a future occurred_on date'
      USING ERRCODE = '23514';
  END IF;

  IF v_existing.activity_type = 'donation_pledge' THEN
    IF p_status = 'completed' THEN
      v_fulfilled_on := coalesce(p_fulfilled_on, v_existing.fulfilled_on, p_occurred_on);
      IF v_fulfilled_on > v_today THEN
        RAISE EXCEPTION 'fulfilled_on cannot be in the future' USING ERRCODE = '23514';
      END IF;
    ELSE
      v_fulfilled_on := NULL;
    END IF;
  ELSE
    IF p_fulfilled_on IS NOT NULL THEN
      RAISE EXCEPTION 'Only donation_pledge activities may set fulfilled_on' USING ERRCODE = '23514';
    END IF;
    v_fulfilled_on := NULL;
  END IF;

  UPDATE public.supporter_activities sa
  SET status = p_status,
      occurred_on = p_occurred_on,
      title = btrim(coalesce(p_title, '')),
      notes = coalesce(p_notes, ''),
      amount_cents = p_amount_cents,
      visibility = p_visibility,
      fulfilled_on = v_fulfilled_on
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'supporter_activity.updated', 'supporter_activity', v_updated.id,
    jsonb_build_object(
      'person_id', p_person_id,
      'activity_type', v_updated.activity_type,
      'status', v_updated.status,
      'visibility', v_updated.visibility,
      'fulfilled_on', v_updated.fulfilled_on
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supporter_activity(
  uuid, uuid, text, uuid, uuid, text, date, text, text, integer, text, text, date
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supporter_activity(
  uuid, uuid, text, uuid, uuid, text, date, text, text, integer, text, text, date
) TO service_role;

-- 8.8 get_org_supporter_summary (adds fulfilled_donors, pledged_total_cents, fulfilled_total_cents; excludes DNC from lapsed)
CREATE OR REPLACE FUNCTION public.get_org_supporter_summary(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_lapsed_days integer DEFAULT 30
)
RETURNS TABLE (
  total_supporters integer,
  volunteers integer,
  attended_volunteers integer,
  yard_sign_hosts integer,
  house_party_hosts integer,
  endorsements integer,
  pledged_donors integer,
  fulfilled_donors integer,
  pledged_total_cents bigint,
  fulfilled_total_cents bigint,
  portal_activated integer,
  lapsed_count integer,
  lapsed_days integer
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
  v_lapsed_days integer;
  v_today date;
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
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    (v_is_platform_admin AND coalesce(p_actor_aal, '') = 'aal2')
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2')
    OR v_role = 'organizer',
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to view supporter summary'
      USING ERRCODE = '42501';
  END IF;

  v_lapsed_days := GREATEST(7, LEAST(365, coalesce(p_lapsed_days, 30)));
  v_today := (now() AT TIME ZONE v_org_tz)::date;
  v_can_financial := private.actor_can_access_org_financials(
    p_org_id,
    p_actor_user_id,
    p_actor_aal
  );

  RETURN QUERY
  WITH rsvp_agg AS (
    SELECT
      r.person_id,
      bool_or(r.status IN ('confirmed', 'attended')) AS is_volunteer,
      bool_or(r.status = 'attended') AS is_attended,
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
      ) AS max_rsvp_engaged_on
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
      bool_or(a.activity_type = 'donation_pledge' AND a.status = 'planned') AS is_pledged_donor,
      bool_or(a.activity_type = 'donation_pledge' AND a.status = 'completed') AS is_fulfilled_donor,
      coalesce(sum(a.amount_cents) FILTER (
        WHERE a.activity_type = 'donation_pledge' AND a.status = 'planned'
      ), 0)::bigint AS pledged_cents,
      coalesce(sum(a.amount_cents) FILTER (
        WHERE a.activity_type = 'donation_pledge' AND a.status = 'completed'
      ), 0)::bigint AS fulfilled_cents,
      max(a.occurred_on) FILTER (
        WHERE a.status = 'completed'
          AND a.activity_type <> 'donation_pledge'
          AND a.occurred_on <= v_today
      ) AS max_activity_engaged_on
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
  ),
  account_agg AS (
    SELECT pa.person_id
    FROM public.person_accounts pa
    WHERE pa.org_id = p_org_id
    GROUP BY pa.person_id
  ),
  person_flags AS (
    SELECT
      p.id,
      coalesce(ra.is_volunteer, false) AS is_volunteer,
      coalesce(ra.is_attended, false) AS is_attended,
      coalesce(aa.is_yard_sign_host, false) AS is_yard_sign_host,
      coalesce(aa.is_house_party_host, false) AS is_house_party_host,
      coalesce(aa.is_endorsement, false) AS is_endorsement,
      coalesce(aa.is_pledged_donor, false) AS is_pledged_donor,
      coalesce(aa.is_fulfilled_donor, false) AS is_fulfilled_donor,
      coalesce(aa.pledged_cents, 0)::bigint AS pledged_cents,
      coalesce(aa.fulfilled_cents, 0)::bigint AS fulfilled_cents,
      (acc.person_id IS NOT NULL) AS has_portal,
      (
        p.do_not_contact = false
        AND (NOT coalesce(ra.has_upcoming_confirmed_rsvp, false))
        AND GREATEST(
          (p.created_at AT TIME ZONE v_org_tz)::date,
          coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
          coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
        ) < (v_today - v_lapsed_days)
      ) AS is_lapsed
    FROM public.people p
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    WHERE p.org_id = p_org_id
  )
  SELECT
    count(*)::int AS total_supporters,
    count(*) FILTER (WHERE pf.is_volunteer)::int AS volunteers,
    count(*) FILTER (WHERE pf.is_attended)::int AS attended_volunteers,
    count(*) FILTER (WHERE pf.is_yard_sign_host)::int AS yard_sign_hosts,
    count(*) FILTER (WHERE pf.is_house_party_host)::int AS house_party_hosts,
    count(*) FILTER (WHERE pf.is_endorsement)::int AS endorsements,
    CASE WHEN v_can_financial THEN count(*) FILTER (WHERE pf.is_pledged_donor)::int ELSE NULL::int END AS pledged_donors,
    CASE WHEN v_can_financial THEN count(*) FILTER (WHERE pf.is_fulfilled_donor)::int ELSE NULL::int END AS fulfilled_donors,
    CASE WHEN v_can_financial THEN coalesce(sum(pf.pledged_cents), 0)::bigint ELSE NULL::bigint END AS pledged_total_cents,
    CASE WHEN v_can_financial THEN coalesce(sum(pf.fulfilled_cents), 0)::bigint ELSE NULL::bigint END AS fulfilled_total_cents,
    count(*) FILTER (WHERE pf.has_portal)::int AS portal_activated,
    count(*) FILTER (WHERE pf.is_lapsed)::int AS lapsed_count,
    v_lapsed_days AS lapsed_days
  FROM person_flags pf;
END;
$$;

REVOKE ALL ON FUNCTION public.get_org_supporter_summary(uuid, uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_org_supporter_summary(uuid, uuid, text, integer)
  TO service_role;

-- 8.9 list_org_supporters (delegates matching to private.segment_matching_people + reliability/contactability/ownership/tags)
CREATE OR REPLACE FUNCTION public.list_org_supporters(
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

  -- Build effective filter_spec from saved segment + ad-hoc filter_spec + legacy p_type/p_lapsed_days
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
      ) AS max_rsvp_engaged_on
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
      ) AS max_activity_engaged_on
    FROM public.supporter_activities a
    WHERE a.org_id = p_org_id
    GROUP BY a.person_id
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
      coalesce(ta.tag_ids, ARRAY[]::uuid[]) AS tag_ids
    FROM matched mt
    INNER JOIN public.people p ON p.id = mt.person_id AND p.org_id = p_org_id
    LEFT JOIN public.email_suppressions es ON es.email = p.email
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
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
-- 9. 12 new server-only SECURITY DEFINER RPCs (service_role only)
-- ---------------------------------------------------------------------------

-- 9.1 upsert_person_external_id
CREATE OR REPLACE FUNCTION public.upsert_person_external_id(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_system text,
  p_external_id text
)
RETURNS public.person_external_ids
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_can_call_time boolean;
  v_sys text;
  v_ext text;
  v_row public.person_external_ids;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to manage external IDs' USING ERRCODE = '42501';
  END IF;

  v_sys := lower(btrim(coalesce(p_system, '')));
  v_ext := btrim(coalesce(p_external_id, ''));
  IF v_sys NOT IN ('van', 'actblue', 'action_network', 'ngp') THEN
    RAISE EXCEPTION 'Invalid external ID system' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_ext) NOT BETWEEN 1 AND 64 THEN
    RAISE EXCEPTION 'external_id must be between 1 and 64 characters' USING ERRCODE = '22023';
  END IF;

  IF v_sys IN ('actblue', 'ngp') THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for % IDs', v_sys
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.people p WHERE p.id = p_person_id AND p.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.person_external_ids (org_id, person_id, system, external_id, created_by)
  VALUES (p_org_id, p_person_id, v_sys, v_ext, p_actor_user_id)
  ON CONFLICT ON CONSTRAINT person_external_ids_org_person_system_key DO UPDATE
    SET external_id = EXCLUDED.external_id
  RETURNING * INTO v_row;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'person_external_id.upserted', 'person', p_person_id,
    jsonb_build_object('system', v_sys)
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_person_external_id(uuid, uuid, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_person_external_id(uuid, uuid, text, uuid, text, text)
  TO service_role;

-- 9.2 delete_person_external_id
CREATE OR REPLACE FUNCTION public.delete_person_external_id(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_system text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_can_call_time boolean;
  v_sys text;
  v_deleted_id uuid;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to delete external IDs' USING ERRCODE = '42501';
  END IF;

  v_sys := lower(btrim(coalesce(p_system, '')));
  IF v_sys NOT IN ('van', 'actblue', 'action_network', 'ngp') THEN
    RAISE EXCEPTION 'Invalid external ID system' USING ERRCODE = '22023';
  END IF;

  IF v_sys IN ('actblue', 'ngp') THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for % IDs', v_sys
        USING ERRCODE = '42501';
    END IF;
  END IF;

  DELETE FROM public.person_external_ids pei
  WHERE pei.org_id = p_org_id
    AND pei.person_id = p_person_id
    AND pei.system = v_sys
  RETURNING pei.id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'External ID not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'person_external_id.deleted', 'person', p_person_id,
    jsonb_build_object('system', v_sys)
  );

  RETURN v_deleted_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_person_external_id(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_person_external_id(uuid, uuid, text, uuid, text)
  TO service_role;

-- 9.3 ensure_person_referral_code
CREATE OR REPLACE FUNCTION public.ensure_person_referral_code(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_code text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_existing text;
  v_code text;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to manage referral codes' USING ERRCODE = '42501';
  END IF;

  SELECT p.referral_code INTO v_existing
  FROM public.people p
  WHERE p.id = p_person_id AND p.org_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  v_code := lower(btrim(coalesce(p_code, '')));
  IF v_code !~ '^[a-z0-9]{8,24}$' THEN
    RAISE EXCEPTION 'Invalid referral_code format' USING ERRCODE = '22023';
  END IF;

  UPDATE public.people p
  SET referral_code = v_code
  WHERE p.id = p_person_id AND p.org_id = p_org_id;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (p_org_id, p_actor_user_id, 'supporter.referral_code_ensured', 'person', p_person_id, '{}'::jsonb);

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_person_referral_code(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_person_referral_code(uuid, uuid, text, uuid, text)
  TO service_role;

-- 9.4 rotate_person_referral_code (admin aal2 only; NULL revokes)
CREATE OR REPLACE FUNCTION public.rotate_person_referral_code(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_new_code text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_code text;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF v_role IS DISTINCT FROM 'admin' OR coalesce(p_actor_aal, '') <> 'aal2' THEN
    RAISE EXCEPTION 'Admin with MFA (aal2) required to rotate or revoke referral codes'
      USING ERRCODE = '42501';
  END IF;

  IF p_new_code IS NOT NULL THEN
    v_code := lower(btrim(p_new_code));
    IF v_code !~ '^[a-z0-9]{8,24}$' THEN
      RAISE EXCEPTION 'Invalid referral_code format' USING ERRCODE = '22023';
    END IF;
  ELSE
    v_code := NULL;
  END IF;

  UPDATE public.people p
  SET referral_code = v_code
  WHERE p.id = p_person_id AND p.org_id = p_org_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'supporter.referral_code_rotated', 'person', p_person_id,
    jsonb_build_object('revoked', v_code IS NULL)
  );

  RETURN v_code;
END;
$$;

REVOKE ALL ON FUNCTION public.rotate_person_referral_code(uuid, uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rotate_person_referral_code(uuid, uuid, text, uuid, text)
  TO service_role;

-- 9.5 create_supporter_tag (cap 50/org with pg_advisory_xact_lock)
CREATE OR REPLACE FUNCTION public.create_supporter_tag(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_name text,
  p_slug text,
  p_color text DEFAULT '#5B3E8C'
)
RETURNS public.supporter_tags
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_tag_count integer;
  v_tag public.supporter_tags;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to create tags' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('supporter_tags:' || p_org_id::text, 0));

  SELECT count(*)::int INTO v_tag_count
  FROM public.supporter_tags st
  WHERE st.org_id = p_org_id;

  IF v_tag_count >= 50 THEN
    RAISE EXCEPTION 'Maximum of 50 tags per organization reached' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.supporter_tags (org_id, name, slug, color, created_by)
  VALUES (
    p_org_id,
    btrim(coalesce(p_name, '')),
    lower(btrim(coalesce(p_slug, ''))),
    upper(btrim(coalesce(p_color, '#5B3E8C'))),
    p_actor_user_id
  )
  RETURNING * INTO v_tag;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'supporter_tag.created', 'supporter_tag', v_tag.id,
    jsonb_build_object('slug', v_tag.slug)
  );

  RETURN v_tag;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supporter_tag(uuid, uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supporter_tag(uuid, uuid, text, text, text, text)
  TO service_role;

-- 9.6 delete_supporter_tag (blocks with 23503 tag_in_use if referenced by saved_segments)
CREATE OR REPLACE FUNCTION public.delete_supporter_tag(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_tag_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_deleted_id uuid;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to delete tags' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('supporter_tags:' || p_org_id::text, 0));

  IF EXISTS (
    SELECT 1
    FROM public.saved_segments ss
    WHERE ss.org_id = p_org_id
      AND jsonb_typeof(ss.filter_spec -> 'tag_ids') = 'array'
      AND (ss.filter_spec -> 'tag_ids') ? p_tag_id::text
  ) THEN
    RAISE EXCEPTION 'tag_in_use: tag is referenced by one or more saved segments'
      USING ERRCODE = '23503';
  END IF;

  DELETE FROM public.supporter_tags st
  WHERE st.id = p_tag_id AND st.org_id = p_org_id
  RETURNING st.id INTO v_deleted_id;

  IF v_deleted_id IS NULL THEN
    RAISE EXCEPTION 'Tag not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (p_org_id, p_actor_user_id, 'supporter_tag.deleted', 'supporter_tag', v_deleted_id, '{}'::jsonb);

  RETURN v_deleted_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_supporter_tag(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_supporter_tag(uuid, uuid, text, uuid)
  TO service_role;

-- 9.7 set_person_tags (cap 20/person with pg_advisory_xact_lock)
CREATE OR REPLACE FUNCTION public.set_person_tags(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_tag_ids uuid[]
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_deduped uuid[] := '{}'::uuid[];
  v_valid_count integer := 0;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to update person tags' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.people p WHERE p.id = p_person_id AND p.org_id = p_org_id
  ) THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('person_tags:' || p_org_id::text || ':' || p_person_id::text, 0)
  );

  SELECT coalesce(array_agg(DISTINCT t ORDER BY t), '{}'::uuid[])
  INTO v_deduped
  FROM unnest(coalesce(p_tag_ids, '{}'::uuid[])) AS t
  WHERE t IS NOT NULL;

  IF cardinality(v_deduped) > 20 THEN
    RAISE EXCEPTION 'Maximum of 20 tags per supporter exceeded' USING ERRCODE = '23514';
  END IF;

  IF cardinality(v_deduped) > 0 THEN
    SELECT count(*)::int INTO v_valid_count
    FROM public.supporter_tags st
    WHERE st.org_id = p_org_id
      AND st.id = ANY(v_deduped);

    IF v_valid_count <> cardinality(v_deduped) THEN
      RAISE EXCEPTION 'One or more tags do not belong to this organization' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  DELETE FROM public.person_tags pt
  WHERE pt.org_id = p_org_id
    AND pt.person_id = p_person_id;

  IF cardinality(v_deduped) > 0 THEN
    INSERT INTO public.person_tags (org_id, person_id, tag_id, created_by)
    SELECT p_org_id, p_person_id, t, p_actor_user_id
    FROM unnest(v_deduped) AS t;
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'person_tags.updated', 'person', p_person_id,
    jsonb_build_object('tag_count', cardinality(v_deduped))
  );

  RETURN v_deduped;
END;
$$;

REVOKE ALL ON FUNCTION public.set_person_tags(uuid, uuid, text, uuid, uuid[])
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_person_tags(uuid, uuid, text, uuid, uuid[])
  TO service_role;

-- 9.8 create_saved_segment (cap 50/org, SQL-derived requires_financial_access)
CREATE OR REPLACE FUNCTION public.create_saved_segment(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_name text,
  p_description text,
  p_filter_spec jsonb
)
RETURNS public.saved_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_can_call_time boolean;
  v_requires_financial boolean;
  v_count integer;
  v_seg public.saved_segments;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to create saved segments' USING ERRCODE = '42501';
  END IF;

  v_requires_financial := private.validate_segment_filter_spec(p_filter_spec);
  IF v_requires_financial THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for financial segments'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('saved_segments:' || p_org_id::text, 0));

  SELECT count(*)::int INTO v_count
  FROM public.saved_segments ss
  WHERE ss.org_id = p_org_id;

  IF v_count >= 50 THEN
    RAISE EXCEPTION 'Maximum of 50 saved segments per organization reached' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.saved_segments (
    org_id, name, description, filter_spec, requires_financial_access, created_by
  ) VALUES (
    p_org_id,
    btrim(coalesce(p_name, '')),
    coalesce(p_description, ''),
    p_filter_spec,
    v_requires_financial,
    p_actor_user_id
  )
  RETURNING * INTO v_seg;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'saved_segment.created', 'saved_segment', v_seg.id,
    jsonb_build_object('requires_financial_access', v_requires_financial)
  );

  RETURN v_seg;
END;
$$;

REVOKE ALL ON FUNCTION public.create_saved_segment(uuid, uuid, text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_saved_segment(uuid, uuid, text, text, text, jsonb)
  TO service_role;

-- 9.9 update_saved_segment
CREATE OR REPLACE FUNCTION public.update_saved_segment(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_segment_id uuid,
  p_name text,
  p_description text,
  p_filter_spec jsonb
)
RETURNS public.saved_segments
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_can_call_time boolean;
  v_existing public.saved_segments;
  v_new_requires_financial boolean;
  v_updated public.saved_segments;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to update saved segments' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.saved_segments ss
  WHERE ss.id = p_segment_id AND ss.org_id = p_org_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
  END IF;

  v_new_requires_financial := private.validate_segment_filter_spec(p_filter_spec);

  IF v_existing.requires_financial_access OR v_new_requires_financial THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for financial segments'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  UPDATE public.saved_segments ss
  SET name = btrim(coalesce(p_name, '')),
      description = coalesce(p_description, ''),
      filter_spec = p_filter_spec,
      requires_financial_access = v_new_requires_financial
  WHERE ss.id = p_segment_id AND ss.org_id = p_org_id
  RETURNING * INTO v_updated;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'saved_segment.updated', 'saved_segment', v_updated.id,
    jsonb_build_object('requires_financial_access', v_new_requires_financial)
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_saved_segment(uuid, uuid, text, uuid, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_saved_segment(uuid, uuid, text, uuid, text, text, jsonb)
  TO service_role;

-- 9.10 delete_saved_segment
CREATE OR REPLACE FUNCTION public.delete_saved_segment(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_segment_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_can_call_time boolean;
  v_existing public.saved_segments;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role, m.can_call_time INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to delete saved segments' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_existing
  FROM public.saved_segments ss
  WHERE ss.id = p_segment_id AND ss.org_id = p_org_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Saved segment not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing.requires_financial_access THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for financial segments'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  DELETE FROM public.saved_segments ss
  WHERE ss.id = p_segment_id AND ss.org_id = p_org_id;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (p_org_id, p_actor_user_id, 'saved_segment.deleted', 'saved_segment', p_segment_id, '{}'::jsonb);

  RETURN p_segment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_saved_segment(uuid, uuid, text, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_saved_segment(uuid, uuid, text, uuid)
  TO service_role;

-- 9.11 list_saved_segments_with_counts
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
  v_role text;
  v_is_platform_admin boolean := false;
  v_can_financial boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_org_id) THEN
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

  v_can_financial := private.actor_can_access_org_financials(
    p_org_id,
    p_actor_user_id,
    p_actor_aal
  );

  RETURN QUERY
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
    (
      SELECT count(*)::int
      FROM private.segment_matching_people(p_org_id, ss.filter_spec, v_can_financial, false)
    ) AS match_count
  FROM public.saved_segments ss
  WHERE ss.org_id = p_org_id
    AND (
      v_can_financial
      OR (
        ss.requires_financial_access = false
        AND coalesce(ss.filter_spec ->> 'activity_type', '') <> 'donation_pledge'
      )
    )
  ORDER BY lower(ss.name) ASC, ss.created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_saved_segments_with_counts(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_saved_segments_with_counts(uuid, uuid, text)
  TO service_role;

-- 9.12 assign_supporter_owner_and_next_action
CREATE OR REPLACE FUNCTION public.assign_supporter_owner_and_next_action(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_owner_person_id uuid,
  p_next_action_at date,
  p_pipeline_stage text DEFAULT NULL
)
RETURNS public.people
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_role text;
  v_person public.people;
BEGIN
  SELECT o.status INTO v_org_status FROM public.orgs o WHERE o.id = p_org_id;
  IF v_org_status IS NULL THEN
    RAISE EXCEPTION 'Organization not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_org_status <> 'active' THEN
    RAISE EXCEPTION 'Organization is suspended' USING ERRCODE = '42501';
  END IF;
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT m.role INTO v_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer' OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to assign supporters' USING ERRCODE = '42501';
  END IF;

  IF p_owner_person_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.person_accounts pa
      INNER JOIN public.memberships m
        ON m.org_id = pa.org_id
       AND m.user_id = pa.user_id
      WHERE pa.org_id = p_org_id
        AND pa.person_id = p_owner_person_id
    ) THEN
      RAISE EXCEPTION 'owner_person_id must be linked to an active staff member in this organization'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF p_pipeline_stage IS NOT NULL AND p_pipeline_stage NOT IN ('prospect', 'active', 'leader', 'inactive') THEN
    RAISE EXCEPTION 'Invalid pipeline_stage: %', p_pipeline_stage USING ERRCODE = '22023';
  END IF;

  UPDATE public.people p
  SET owner_person_id = p_owner_person_id,
      next_action_at = p_next_action_at,
      pipeline_stage = coalesce(p_pipeline_stage, p.pipeline_stage)
  WHERE p.id = p_person_id
    AND p.org_id = p_org_id
  RETURNING * INTO v_person;

  IF v_person.id IS NULL THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_log (org_id, actor_user_id, action, target_type, target_id, metadata)
  VALUES (
    p_org_id, p_actor_user_id, 'supporter.assignment_updated', 'person', p_person_id,
    jsonb_build_object(
      'owner_person_id', p_owner_person_id,
      'next_action_at', p_next_action_at,
      'pipeline_stage', v_person.pipeline_stage
    )
  );

  RETURN v_person;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_supporter_owner_and_next_action(uuid, uuid, text, uuid, uuid, date, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assign_supporter_owner_and_next_action(uuid, uuid, text, uuid, uuid, date, text)
  TO service_role;
