-- Batch C1 Migration: Supporter CRM, Unified Profile & Progressive Supporter Access
-- Governing spec: docs/batch-c1-supporter-crm-spec.md (v1.1) & AGENTS.md

-- ---------------------------------------------------------------------------
-- 1. Schema alterations & index (memberships, people, rsvps)
-- ---------------------------------------------------------------------------
ALTER TABLE public.memberships
  ADD COLUMN can_call_time boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT memberships_call_time_role_check
    CHECK (NOT can_call_time OR role = 'organizer');

ALTER TABLE public.people
  ADD COLUMN notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

CREATE TRIGGER trg_people_updated_at
  BEFORE UPDATE ON public.people
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

CREATE INDEX rsvps_org_person_idx
  ON public.rsvps (org_id, person_id);

-- ---------------------------------------------------------------------------
-- 2. New table: public.person_accounts (server-only)
-- ---------------------------------------------------------------------------
CREATE TABLE public.person_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT person_accounts_person_org_fkey
    FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  CONSTRAINT person_accounts_org_user_key UNIQUE (org_id, user_id),
  CONSTRAINT person_accounts_org_person_key UNIQUE (org_id, person_id)
);

CREATE INDEX person_accounts_user_idx ON public.person_accounts (user_id);

ALTER TABLE public.person_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.person_accounts TO service_role;

-- ---------------------------------------------------------------------------
-- 3. New table: public.supporter_activities
-- ---------------------------------------------------------------------------
CREATE TABLE public.supporter_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  activity_type text NOT NULL CHECK (
    activity_type IN (
      'yard_sign',
      'house_party',
      'donation_pledge',
      'endorsement',
      'outreach_touch',
      'custom'
    )
  ),
  status text NOT NULL DEFAULT 'completed' CHECK (
    status IN ('planned', 'completed', 'cancelled')
  ),
  occurred_on date NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 160),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  amount_cents integer CHECK (
    amount_cents IS NULL OR (amount_cents > 0 AND amount_cents <= 100000000)
  ),
  visibility text NOT NULL DEFAULT 'staff_only' CHECK (
    visibility IN ('supporter_visible', 'staff_only')
  ),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_person_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT supporter_activities_person_org_fkey
    FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  CONSTRAINT supporter_activities_creator_person_org_fkey
    FOREIGN KEY (created_by_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (created_by_person_id),
  CONSTRAINT supporter_activities_amount_type_check
    CHECK (
      (activity_type = 'donation_pledge' AND amount_cents IS NOT NULL)
      OR (activity_type <> 'donation_pledge' AND amount_cents IS NULL)
    )
);

CREATE INDEX supporter_activities_org_person_date_idx
  ON public.supporter_activities (org_id, person_id, occurred_on DESC, created_at DESC);

CREATE INDEX supporter_activities_org_type_status_idx
  ON public.supporter_activities (org_id, activity_type, status, occurred_on DESC);

CREATE TRIGGER trg_supporter_activities_updated_at
  BEFORE UPDATE ON public.supporter_activities
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();

ALTER TABLE public.supporter_activities ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.supporter_activities FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.supporter_activities TO authenticated;
GRANT ALL ON public.supporter_activities TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Private schema helpers & staff-only RLS policy on supporter_activities
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.can_access_org_financials(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    private.is_platform_admin()
    OR private.user_org_role(p_org_id) = 'admin'
    OR (
      auth.uid() IS NOT NULL
      AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      AND EXISTS (
        SELECT 1
        FROM public.memberships m
        WHERE m.org_id = p_org_id
          AND m.user_id = auth.uid()
          AND m.role = 'organizer'
          AND m.can_call_time = true
      )
    );
$$;

REVOKE ALL ON FUNCTION private.can_access_org_financials(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.can_access_org_financials(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.actor_can_access_org_financials(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    p_actor_user_id IS NOT NULL
    AND coalesce(p_actor_aal, '') = 'aal2'
    AND (
      EXISTS (
        SELECT 1
        FROM public.platform_admins pa
        WHERE pa.user_id = p_actor_user_id
      )
      OR EXISTS (
        SELECT 1
        FROM public.memberships m
        WHERE m.org_id = p_org_id
          AND m.user_id = p_actor_user_id
          AND (
            m.role = 'admin'
            OR (m.role = 'organizer' AND m.can_call_time = true)
          )
      )
    );
$$;

REVOKE ALL ON FUNCTION private.actor_can_access_org_financials(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.actor_can_access_org_financials(uuid, uuid, text)
  TO service_role;

CREATE POLICY supporter_activities_select_authenticated
  ON public.supporter_activities
  FOR SELECT
  TO authenticated
  USING (
    private.can_access_org_financials(org_id)
    OR (
      private.user_org_role(org_id) = 'organizer'
      AND activity_type <> 'donation_pledge'
    )
  );

-- ---------------------------------------------------------------------------
-- 5. Server-only SECURITY DEFINER RPCs (service_role only)
-- ---------------------------------------------------------------------------

-- RPC 1: create_supporter_person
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
  p_unsub_key_ver smallint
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
  v_phone := NULLIF(btrim(coalesce(p_phone, '')), '');
  v_notes := coalesce(p_notes, '');

  IF v_first_name = '' OR v_last_name = '' OR v_email = '' THEN
    RAISE EXCEPTION 'first_name, last_name, and email are required' USING ERRCODE = '22023';
  END IF;

  IF p_person_id IS NULL OR coalesce(btrim(p_unsub_hash), '') = '' OR p_unsub_key_ver IS NULL THEN
    RAISE EXCEPTION 'person_id, unsubscribe hash, and key version are required' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.people (
    id,
    org_id,
    first_name,
    last_name,
    email,
    phone,
    notes,
    unsubscribe_token_hash,
    unsubscribe_key_version
  ) VALUES (
    p_person_id,
    p_org_id,
    v_first_name,
    v_last_name,
    v_email,
    v_phone,
    v_notes,
    p_unsub_hash,
    p_unsub_key_ver
  )
  RETURNING * INTO v_person;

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
    'supporter.created',
    'person',
    v_person.id,
    jsonb_build_object('source', 'crm')
  );

  RETURN v_person;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text, text, text, smallint
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text, text, text, smallint
) TO service_role;

-- RPC 2: update_supporter_person
CREATE OR REPLACE FUNCTION public.update_supporter_person(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_person_id uuid,
  p_first_name text,
  p_last_name text,
  p_phone text,
  p_notes text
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
  v_phone text;
  v_notes text;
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
    RAISE EXCEPTION 'Insufficient privilege to update supporters' USING ERRCODE = '42501';
  END IF;

  v_first_name := btrim(coalesce(p_first_name, ''));
  v_last_name := btrim(coalesce(p_last_name, ''));
  v_phone := NULLIF(btrim(coalesce(p_phone, '')), '');
  v_notes := coalesce(p_notes, '');

  IF v_first_name = '' OR v_last_name = '' THEN
    RAISE EXCEPTION 'first_name and last_name are required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.people p
  SET first_name = v_first_name,
      last_name = v_last_name,
      phone = v_phone,
      notes = v_notes
  WHERE p.id = p_person_id
    AND p.org_id = p_org_id
  RETURNING * INTO v_person;

  IF v_person.id IS NULL THEN
    RAISE EXCEPTION 'Supporter not found' USING ERRCODE = 'P0002';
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
    'supporter.updated',
    'person',
    v_person.id,
    '{}'::jsonb
  );

  RETURN v_person;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supporter_person(
  uuid, uuid, text, uuid, text, text, text, text
) TO service_role;

-- RPC 3: create_supporter_activity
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
  p_visibility text DEFAULT 'staff_only'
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
  v_actor_person_id uuid;
  v_activity public.supporter_activities;
BEGIN
  SELECT o.status, o.timezone
  INTO v_org_status, v_org_tz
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

  SELECT m.role, m.can_call_time
  INTO v_role, v_can_call_time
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
    SELECT 1
    FROM public.people p
    WHERE p.id = p_person_id
      AND p.org_id = p_org_id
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

  SELECT pa.person_id INTO v_actor_person_id
  FROM public.person_accounts pa
  WHERE pa.org_id = p_org_id
    AND pa.user_id = p_actor_user_id;

  INSERT INTO public.supporter_activities (
    org_id,
    person_id,
    activity_type,
    status,
    occurred_on,
    title,
    notes,
    amount_cents,
    visibility,
    created_by,
    created_by_person_id
  ) VALUES (
    p_org_id,
    p_person_id,
    p_activity_type,
    v_status,
    p_occurred_on,
    btrim(coalesce(p_title, '')),
    coalesce(p_notes, ''),
    p_amount_cents,
    v_visibility,
    p_actor_user_id,
    v_actor_person_id
  )
  RETURNING * INTO v_activity;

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
    'supporter_activity.created',
    'supporter_activity',
    v_activity.id,
    jsonb_build_object(
      'person_id', p_person_id,
      'activity_type', v_activity.activity_type,
      'status', v_activity.status,
      'visibility', v_activity.visibility
    )
  );

  RETURN v_activity;
END;
$$;

REVOKE ALL ON FUNCTION public.create_supporter_activity(
  uuid, uuid, text, uuid, text, text, date, text, text, integer, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_supporter_activity(
  uuid, uuid, text, uuid, text, text, date, text, text, integer, text
) TO service_role;

-- RPC 4: update_supporter_activity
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
  p_activity_type text DEFAULT NULL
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
  v_existing public.supporter_activities;
  v_updated public.supporter_activities;
BEGIN
  SELECT o.status, o.timezone
  INTO v_org_status, v_org_tz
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

  SELECT m.role, m.can_call_time
  INTO v_role, v_can_call_time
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

  SELECT *
  INTO v_existing
  FROM public.supporter_activities sa
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Activity not found' USING ERRCODE = 'P0002';
  END IF;

  -- Check financial auth against BOTH stored and requested activity_type.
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

  -- Enforce activity_type immutability to prevent type-swap bypass.
  IF p_activity_type IS NOT NULL AND p_activity_type <> v_existing.activity_type THEN
    RAISE EXCEPTION 'activity_type cannot be changed after creation'
      USING ERRCODE = '23514';
  END IF;

  v_today := (now() AT TIME ZONE v_org_tz)::date;

  IF p_status = 'completed' AND p_occurred_on > v_today THEN
    RAISE EXCEPTION 'Completed activities cannot have a future occurred_on date'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.supporter_activities sa
  SET status = p_status,
      occurred_on = p_occurred_on,
      title = btrim(coalesce(p_title, '')),
      notes = coalesce(p_notes, ''),
      amount_cents = p_amount_cents,
      visibility = p_visibility
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id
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
    'supporter_activity.updated',
    'supporter_activity',
    v_updated.id,
    jsonb_build_object(
      'person_id', p_person_id,
      'activity_type', v_updated.activity_type,
      'status', v_updated.status,
      'visibility', v_updated.visibility
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_supporter_activity(
  uuid, uuid, text, uuid, uuid, text, date, text, text, integer, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_supporter_activity(
  uuid, uuid, text, uuid, uuid, text, date, text, text, integer, text, text
) TO service_role;

-- RPC 5: delete_supporter_activity
CREATE OR REPLACE FUNCTION public.delete_supporter_activity(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_activity_id uuid,
  p_person_id uuid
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
  v_existing public.supporter_activities;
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

  SELECT m.role, m.can_call_time
  INTO v_role, v_can_call_time
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF NOT coalesce(
    v_role = 'organizer'
    OR (v_role = 'admin' AND coalesce(p_actor_aal, '') = 'aal2'),
    false
  ) THEN
    RAISE EXCEPTION 'Insufficient privilege to delete activities' USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_existing
  FROM public.supporter_activities sa
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id
  FOR UPDATE;

  IF v_existing.id IS NULL THEN
    RAISE EXCEPTION 'Activity not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_existing.activity_type = 'donation_pledge' THEN
    IF NOT coalesce(
      (v_role = 'admin' OR (v_role = 'organizer' AND v_can_call_time = true))
      AND coalesce(p_actor_aal, '') = 'aal2',
      false
    ) THEN
      RAISE EXCEPTION 'Financial authorization with MFA (aal2) required for donation_pledge'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  DELETE FROM public.supporter_activities sa
  WHERE sa.id = p_activity_id
    AND sa.org_id = p_org_id
    AND sa.person_id = p_person_id;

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
    'supporter_activity.deleted',
    'supporter_activity',
    p_activity_id,
    jsonb_build_object(
      'person_id', p_person_id,
      'activity_type', v_existing.activity_type
    )
  );

  RETURN p_activity_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_supporter_activity(uuid, uuid, text, uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_supporter_activity(uuid, uuid, text, uuid, uuid)
  TO service_role;

-- RPC 6: update_member_capabilities
CREATE OR REPLACE FUNCTION public.update_member_capabilities(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_membership_id uuid,
  p_can_call_time boolean
)
RETURNS public.memberships
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_status text;
  v_actor_role text;
  v_target public.memberships;
  v_updated public.memberships;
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

  SELECT m.role INTO v_actor_role
  FROM public.memberships m
  WHERE m.org_id = p_org_id
    AND m.user_id = p_actor_user_id;

  IF v_actor_role IS DISTINCT FROM 'admin' OR coalesce(p_actor_aal, '') <> 'aal2' THEN
    RAISE EXCEPTION 'Admin with MFA (aal2) required to update member capabilities'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
  INTO v_target
  FROM public.memberships m
  WHERE m.id = p_membership_id
    AND m.org_id = p_org_id
  FOR UPDATE;

  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'Membership not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_target.role <> 'organizer' THEN
    RAISE EXCEPTION 'can_call_time can only be set on organizer memberships'
      USING ERRCODE = '23514';
  END IF;

  UPDATE public.memberships m
  SET can_call_time = p_can_call_time
  WHERE m.id = p_membership_id
    AND m.org_id = p_org_id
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
    'member.capabilities_updated',
    'membership',
    v_updated.id,
    jsonb_build_object(
      'target_user_id', v_updated.user_id,
      'can_call_time', v_updated.can_call_time
    )
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.update_member_capabilities(uuid, uuid, text, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_member_capabilities(uuid, uuid, text, uuid, boolean)
  TO service_role;

-- RPC 7: link_verified_person_accounts
CREATE OR REPLACE FUNCTION public.link_verified_person_accounts(
  p_user_id uuid,
  p_verified_email text
)
RETURNS TABLE (
  org_id uuid,
  person_id uuid,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_email text;
  v_rec record;
  v_existing_user_id uuid;
  v_existing_person_id uuid;
BEGIN
  v_email := lower(btrim(coalesce(p_verified_email, '')));

  IF p_user_id IS NULL OR v_email = '' THEN
    RETURN;
  END IF;

  FOR v_rec IN
    SELECT p.org_id, p.id AS person_id
    FROM public.people p
    INNER JOIN public.orgs o ON o.id = p.org_id
    WHERE o.status = 'active'
      AND lower(p.email) = v_email
    ORDER BY p.org_id ASC
  LOOP
    BEGIN
      INSERT INTO public.person_accounts (org_id, person_id, user_id)
      VALUES (v_rec.org_id, v_rec.person_id, p_user_id);

      INSERT INTO public.audit_log (
        org_id,
        actor_user_id,
        action,
        target_type,
        target_id,
        metadata
      ) VALUES (
        v_rec.org_id,
        p_user_id,
        'person_account.linked',
        'person_account',
        v_rec.person_id,
        jsonb_build_object(
          'person_id', v_rec.person_id,
          'user_id', p_user_id
        )
      );

      org_id := v_rec.org_id;
      person_id := v_rec.person_id;
      status := 'linked';
      RETURN NEXT;
    EXCEPTION
      WHEN unique_violation THEN
        v_existing_user_id := NULL;
        v_existing_person_id := NULL;

        SELECT pa.user_id, pa.person_id
        INTO v_existing_user_id, v_existing_person_id
        FROM public.person_accounts pa
        WHERE pa.org_id = v_rec.org_id
          AND (pa.person_id = v_rec.person_id OR pa.user_id = p_user_id)
        LIMIT 1;

        IF v_existing_user_id = p_user_id
           AND v_existing_person_id = v_rec.person_id THEN
          org_id := v_rec.org_id;
          person_id := v_rec.person_id;
          status := 'already_linked';
          RETURN NEXT;
        ELSE
          INSERT INTO public.audit_log (
            org_id,
            actor_user_id,
            action,
            target_type,
            target_id,
            metadata
          ) VALUES (
            v_rec.org_id,
            p_user_id,
            'person_account.link_conflict',
            'person',
            v_rec.person_id,
            jsonb_build_object(
              'person_id', v_rec.person_id,
              'attempted_user_id', p_user_id,
              'existing_user_id', v_existing_user_id,
              'existing_person_id', v_existing_person_id
            )
          );

          org_id := v_rec.org_id;
          person_id := v_rec.person_id;
          status := 'conflict';
          RETURN NEXT;
        END IF;
    END;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.link_verified_person_accounts(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_verified_person_accounts(uuid, text)
  TO service_role;

-- RPC 8: get_org_supporter_summary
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
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_actor_user_id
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
      bool_or(
        a.activity_type = 'yard_sign' AND a.status IN ('planned', 'completed')
      ) AS is_yard_sign_host,
      bool_or(
        a.activity_type = 'house_party' AND a.status IN ('planned', 'completed')
      ) AS is_house_party_host,
      bool_or(
        a.activity_type = 'endorsement' AND a.status = 'completed'
      ) AS is_endorsement,
      bool_or(
        a.activity_type = 'donation_pledge' AND a.status IN ('planned', 'completed')
      ) AS is_pledged_donor,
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
      (acc.person_id IS NOT NULL) AS has_portal,
      (
        (NOT coalesce(ra.has_upcoming_confirmed_rsvp, false))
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
    CASE
      WHEN v_can_financial THEN count(*) FILTER (WHERE pf.is_pledged_donor)::int
      ELSE NULL::int
    END AS pledged_donors,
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

-- RPC 9: list_org_supporters
CREATE OR REPLACE FUNCTION public.list_org_supporters(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_search text DEFAULT NULL,
  p_type text DEFAULT NULL,
  p_lapsed_days integer DEFAULT 30,
  p_page integer DEFAULT 1,
  p_page_size integer DEFAULT 25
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
  attended_rsvp_count integer,
  upcoming_rsvp_count integer,
  activity_count integer,
  activity_types text[],
  last_contacted_on date,
  last_engaged_on date,
  is_lapsed boolean,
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
  v_type text;
  v_search_raw text;
  v_search_pattern text;
  v_lapsed_days integer;
  v_page integer;
  v_page_size integer;
  v_offset integer;
  v_today date;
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
    SELECT 1
    FROM public.platform_admins pa
    WHERE pa.user_id = p_actor_user_id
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

  v_type := lower(btrim(coalesce(p_type, '')));
  IF v_type = 'portal_activated' THEN
    v_type := 'portal';
  END IF;

  IF v_type NOT IN (
    '',
    'all',
    'volunteer',
    'attended',
    'yard_sign',
    'house_party',
    'endorsement',
    'donation_pledge',
    'portal',
    'lapsed'
  ) THEN
    RAISE EXCEPTION 'Invalid supporter filter type: %', v_type
      USING ERRCODE = '22023';
  END IF;

  IF v_type = 'donation_pledge' AND NOT v_can_financial THEN
    RAISE EXCEPTION 'Financial authorization with MFA (aal2) required to filter by donation_pledge'
      USING ERRCODE = '42501';
  END IF;

  v_lapsed_days := GREATEST(7, LEAST(365, coalesce(p_lapsed_days, 30)));
  v_page := GREATEST(1, coalesce(p_page, 1));
  v_page_size := GREATEST(1, LEAST(100, coalesce(p_page_size, 25)));
  v_offset := (v_page - 1) * v_page_size;
  v_today := (now() AT TIME ZONE v_org_tz)::date;

  v_search_raw := btrim(coalesce(p_search, ''));
  IF v_search_raw <> '' THEN
    v_search_pattern := '%' || replace(replace(replace(v_search_raw, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  RETURN QUERY
  WITH rsvp_agg AS (
    SELECT
      r.person_id,
      bool_or(r.status IN ('confirmed', 'attended')) AS is_volunteer,
      bool_or(r.status = 'attended') AS is_attended,
      count(*) FILTER (WHERE r.status = 'attended')::int AS attended_rsvp_count,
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
      bool_or(
        a.activity_type = 'yard_sign' AND a.status IN ('planned', 'completed')
      ) AS is_yard_sign_host,
      bool_or(
        a.activity_type = 'house_party' AND a.status IN ('planned', 'completed')
      ) AS is_house_party_host,
      bool_or(
        a.activity_type = 'endorsement' AND a.status = 'completed'
      ) AS is_endorsement,
      bool_or(
        a.activity_type = 'donation_pledge' AND a.status IN ('planned', 'completed')
      ) AS is_pledged_donor,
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
  person_rows AS (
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
      coalesce(ra.attended_rsvp_count, 0) AS attended_rsvp_count,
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
        (NOT coalesce(ra.has_upcoming_confirmed_rsvp, false))
        AND GREATEST(
          (p.created_at AT TIME ZONE v_org_tz)::date,
          coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
          coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
        ) < (v_today - v_lapsed_days)
      ) AS is_lapsed,
      coalesce(ra.is_volunteer, false) AS is_volunteer,
      coalesce(ra.is_attended, false) AS is_attended,
      coalesce(aa.is_yard_sign_host, false) AS is_yard_sign_host,
      coalesce(aa.is_house_party_host, false) AS is_house_party_host,
      coalesce(aa.is_endorsement, false) AS is_endorsement,
      coalesce(aa.is_pledged_donor, false) AS is_pledged_donor
    FROM public.people p
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    WHERE p.org_id = p_org_id
      AND (
        v_search_pattern IS NULL
        OR p.first_name ILIKE v_search_pattern ESCAPE '\'
        OR p.last_name ILIKE v_search_pattern ESCAPE '\'
        OR (p.first_name || ' ' || p.last_name) ILIKE v_search_pattern ESCAPE '\'
        OR p.email ILIKE v_search_pattern ESCAPE '\'
        OR coalesce(p.phone, '') ILIKE v_search_pattern ESCAPE '\'
      )
  ),
  filtered AS (
    SELECT pr.*
    FROM person_rows pr
    WHERE (
      v_type IN ('', 'all')
      OR (v_type = 'volunteer' AND pr.is_volunteer)
      OR (v_type = 'attended' AND pr.is_attended)
      OR (v_type = 'yard_sign' AND pr.is_yard_sign_host)
      OR (v_type = 'house_party' AND pr.is_house_party_host)
      OR (v_type = 'endorsement' AND pr.is_endorsement)
      OR (v_type = 'donation_pledge' AND pr.is_pledged_donor)
      OR (v_type = 'portal' AND pr.has_portal_account)
      OR (v_type = 'lapsed' AND pr.is_lapsed)
    )
  )
  SELECT
    f.person_id,
    f.first_name,
    f.last_name,
    f.email,
    f.phone,
    f.reminders_opt_out,
    f.created_at,
    f.updated_at,
    f.has_portal_account,
    f.attended_rsvp_count,
    f.upcoming_rsvp_count,
    f.activity_count,
    f.activity_types,
    f.last_contacted_on,
    f.last_engaged_on,
    f.is_lapsed,
    count(*) OVER () AS total_count
  FROM filtered f
  ORDER BY f.last_engaged_on DESC, f.created_at DESC, f.person_id ASC
  LIMIT v_page_size
  OFFSET v_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.list_org_supporters(
  uuid, uuid, text, text, text, integer, integer, integer
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_org_supporters(
  uuid, uuid, text, text, text, integer, integer, integer
) TO service_role;
