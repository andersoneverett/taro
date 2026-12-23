-- Efficiency audit fix (E2): Single-pass org aggregation for list_saved_segments_with_counts
-- Replaces the correlated per-segment call to private.segment_matching_people() (which re-scanned
-- rsvps, supporter_activities, person_accounts, and person_tags up to 50x per request) with a
-- single materialized org-level snapshot evaluated once across all visible saved segments.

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
      END AS f_contactable_channel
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
      array_agg(DISTINCT pt.tag_id) AS tag_ids
    FROM public.person_tags pt
    WHERE pt.org_id = p_org_id
    GROUP BY pt.person_id
  ),
  people_snapshot AS MATERIALIZED (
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
      (es.email IS NOT NULL) AS is_email_suppressed,
      coalesce(ra.is_volunteer, false) AS is_volunteer,
      coalesce(ra.attended_count, 0) AS attended_count,
      coalesce(ra.no_show_count, 0) AS no_show_count,
      coalesce(ra.has_upcoming_confirmed_rsvp, false) AS has_upcoming_confirmed_rsvp,
      coalesce(aa.is_yard_sign_host, false) AS is_yard_sign_host,
      coalesce(aa.is_house_party_host, false) AS is_house_party_host,
      coalesce(aa.is_endorsement, false) AS is_endorsement,
      coalesce(aa.is_pledged_donor, false) AS is_pledged_donor,
      (acc.person_id IS NOT NULL) AS has_portal,
      coalesce(ta.tag_ids, '{}'::uuid[]) AS tag_ids,
      GREATEST(
        (p.created_at AT TIME ZONE v_org_tz)::date,
        coalesce(ra.max_rsvp_engaged_on, DATE '1900-01-01'),
        coalesce(aa.max_activity_engaged_on, DATE '1900-01-01')
      ) AS last_engaged_on
    FROM public.people p
    LEFT JOIN public.email_suppressions es ON es.email = p.email
    LEFT JOIN rsvp_agg ra ON ra.person_id = p.id
    LEFT JOIN activity_agg aa ON aa.person_id = p.id
    LEFT JOIN account_agg acc ON acc.person_id = p.id
    LEFT JOIN tag_agg ta ON ta.person_id = p.id
    WHERE p.org_id = p_org_id
      AND p.do_not_contact = false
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
