# Batch C1.5 Build Spec: Supporter CRM Seams (Attribution, Segments, Fields, Ownership, Contactability, External IDs, Pledge Fulfillment & Reliability)

**Version:** 1.1 (Council-Audited & Hardened — Ready for Final Sign-Off / Freeze)  
**Target Repo:** `AllPolitics` (`/Users/everettanderson/development/AllPolitics/`)  
**Depends On:** V0.1 Core (Stages 1–7), Batch A (Win Plan & Field Log), Batch D (Email Templates, Follow-Ups & Weekly Digest), Batch C1 (Supporter CRM & Progressive Supporter Access — `9eedbe3`)  
**Design Philosophy:** Close the 8 remaining Supporter CRM structural seams right after Batch C1—before Relationship Calling (Batch C2), Import/Broadcast (Batch C3a), Events Power Pack (Batch C3b), and Voter Outreach (Batch B) build on top of `people`. Every column, table, and RPC is multi-tenant safe, zero-leakage for financial/supporter boundaries, and immediately AI- & experiment-ready.

*(Note: Gap-analysis item #9 — nullable `created_by_person_id` on `public.supporter_activities` — already shipped in Batch C1 `20261229000001_batch_c1_supporter_crm.sql`.)*

---

## Changelog (v1.0 → v1.1 — Model Council Findings Resolved & Repo-Verified)

1. **Fixed Invalid PostgreSQL `UNIQUE (org_id, lower(name))` Table Constraint (Model 1 #1, Model 2 C1.5-01):**
   - Moved expression uniqueness on `public.saved_segments` to a standalone `CREATE UNIQUE INDEX saved_segments_org_name_idx ON public.saved_segments (org_id, lower(name));`.
2. **Hardened Public RSVP Attribution Against Self-Referral, Poisoning & Broken RSVPs (Model 1 #2, Model 2 C1.5-14/C1.5-21, Model 3 #2):**
   - Verified the real Stage 4 RPC is `public.create_or_update_rsvp(..., p_person_input jsonb, p_shift_ids uuid[])`—attribution fields (`source_code`, `utm_source`, `utm_medium`, `utm_campaign`, `referral_code`) pass inside `p_person_input` (zero RPC overload needed).
   - Malformed, blank, control-char, or oversized attribution inputs are silently sanitized/truncated/nulled—they can **never** fail a public RSVP.
   - Self-referrals (`v_referrer_person_id = v_person_id`) are silently nulled instead of tripping `people_no_self_referrer_check`.
   - **Dropped `"or currently NULL"`:** `people` first-touch attribution is written **strictly on newly inserted `people` rows** (`ON CONFLICT (org_id, lower(email)) DO UPDATE` never modifies `people` attribution), preventing unauthenticated poisoning of existing supporters while still recording per-RSVP attribution on the new `rsvps` row.
3. **Wired `do_not_contact` & `bad_email` Into Automated Reminders & Post-Shift Follow-Ups (Model 1 #3):**
   - Updated `claim_due_reminders`, `claim_due_followups`, and send-time checks in `reminders.ts` / `followups.ts` to skip `p.do_not_contact = true` and `p.bad_email = true`.
   - Explicitly preserved transactional confirmations/cancellations (`email_outbox`) requested directly by the volunteer.
   - Preserved Batch C1's `reminders_opt_out` behavior: opted-out supporters remain visible in `lapsed` with a `"No reminder emails"` badge; only `do_not_contact = true` excludes from `lapsed` by default.
   - Clearing `do_not_contact` or `do_not_call` (`true` → `false`) is **`admin (aal2)`-only** with explicit `audit_log` recording (`supporter.contactability_updated`); updating `phone` resets `bad_phone = false`; live `email_suppressions` join is authoritative over `bad_email`.
4. **Moved External IDs to Finance-Isolated `public.person_external_ids` Table (Model 1 #4, Model 3 #6):**
   - Prevents ordinary organizers from inferring donor status via `actblue_id` or `ngp_id` on `people`, avoids adding 4 extra partial unique indexes to the hot `people` write path, and gates `system IN ('actblue', 'ngp')` strictly behind `can_access_org_financials(org_id)` (`aal2`) in both RLS and RPCs. Conflict errors return a generic `409 external_id_conflict` without leaking which person holds the ID.
5. **Single SQL Segment Evaluator, Strict Validation & Zero Silent Widening (Model 1 #6/#7/#8, Model 2 C1.5-02/C1.5-06/C1.5-12, Model 3 #3/#9):**
   - Defined one canonical SQL helper `private.segment_matching_people(p_org_id, p_filter_spec, p_can_financial, p_include_uncontactable)` shared by `list_org_supporters`, `list_saved_segments_with_counts`, Batch C2 calling, and Batch C3a broadcasts.
   - Removed `all_including_dnc` from `saved_segments.filter_spec` (inspection-only query param on the CRM directory, never persisted in a reusable segment).
   - `requires_financial_access` is always derived in SQL on create/update AND enforced by a DB `CHECK` constraint (`coalesce(filter_spec ->> 'activity_type', '') <> 'donation_pledge' OR requires_financial_access = true`).
   - Unknown keys or out-of-bounds values are rejected (`22023`); missing/cross-org `tag_id` or `owner_person_id` fails closed (0 rows); deleting a tag referenced by any saved segment is blocked (`409 tag_in_use`); segments capped at `50`/org and tags at `50`/org (`20`/person) using `pg_advisory_xact_lock` for concurrency safety.
6. **Bidirectional `fulfilled_on` Lifecycle & Exact Pledge Total Semantics (Model 1 #9, Model 2 C1.5-05, Model 3 #8):**
   - Migration order strictly: `ADD COLUMN fulfilled_on` → backfill `SET fulfilled_on = LEAST(occurred_on, (now() AT TIME ZONE o.timezone)::date)` for existing completed pledges → `ADD CONSTRAINT` enforcing `(status = 'completed') = (fulfilled_on IS NOT NULL)` for `donation_pledge` and `fulfilled_on IS NULL` for all other types.
   - `pledged_total_cents` = `SUM(amount_cents)` for `status = 'planned'` (outstanding); `fulfilled_total_cents` = `SUM(amount_cents)` for `status = 'completed'` (fulfilled); `cancelled` excluded (zero double-counting).
7. **Clean Pipeline Stages, Staff-Only Owners, Normalized Arrays, Reliability Contract & Explicit `DROP FUNCTION` (Model 1/2/3):**
   - Removed `'lapsed'` from `pipeline_stage` (`('prospect', 'active', 'leader', 'inactive')`); backfilled existing attended volunteers to `'active'` so computed `is_lapsed` is the single source of truth.
   - Verified `people` and `rsvps` ALREADY deny supporters via Stage 1 RLS (`people_select_authenticated` requires `admin`/`organizer`/`platform_admin`, never `person_accounts`); added explicit Stage C1.5 direct-PostgREST regression test.
   - `owner_person_id` must reference a `person_accounts`-linked active org staff member (`admin`/`organizer`), cleared automatically if that staff member's membership is deleted.
   - Normalized `skills`, `availability`, `interests` (trimmed, lowercased, deduped, `1..40` chars each).
   - Standardized reliability field names (`attended_count`, `no_show_count`, `show_rate`, `is_repeat_volunteer`, `last_attended_on`) using `COUNT(DISTINCT r.shift_id)` and requiring `attended_count + no_show_count >= 3` for `show_rate` sorting/filtering.
   - Explicit `DROP FUNCTION` for every modified C1 RPC signature before recreating + `REVOKE ALL` / `GRANT EXECUTE TO service_role`.

---

## 1. Objectives & Explicit Non-Goals

### 1.1 Objectives (8 CRM Seams)
1. **Source Attribution & Referral Links:** Capture `source_code`, `utm_source`, `utm_medium`, `utm_campaign`, and `referrer_person_id` on public RSVPs (`rsvps` + new-row-only first-touch on `people`) and manual supporter creation. Support org-scoped referral links (`?ref=<referral_code>&src=...&utm_...`), display on Supporter Profile, and filter in the CRM directory.
2. **Tags & Reusable Saved Segments:** Add org-scoped `supporter_tags`, `person_tags`, and `saved_segments` evaluated by one canonical SQL function, directly reusable by Batch C2 calling queues and Batch C3a broadcasts.
3. **Structured Supporter Profile Fields:** First-class typed columns on `people` for `ward_precinct`, `preferred_language`, `skills text[]`, `availability text[]`, and `interests text[]` (normalized, filterable).
4. **Ownership, Pipeline Stage & Next Action:** Add `owner_person_id` (staff-linked people only), `next_action_at`, and `pipeline_stage` (`prospect`, `active`, `leader`, `inactive`) on `people`, exposed on Supporter Profile, Lapsed view, and Captain Candidates list.
5. **Full Contactability & Live Suppression Sync:** Add `do_not_call`, `do_not_contact`, `bad_email`, `bad_phone`, and `preferred_contact_method` on `people`, joined live against `public.email_suppressions`, and enforce `do_not_contact`/`bad_email` inside automated reminder and post-shift follow-up pipelines.
6. **Finance-Isolated External System IDs:** Dedicated `public.person_external_ids` table supporting `van`, `actblue`, `action_network`, and `ngp` with per-org uniqueness; `actblue`/`ngp` gated strictly behind `can_access_org_financials(org_id)` (`aal2`), included in `admin` CSV export.
7. **Pledge Fulfillment Tracking:** Bidirectional `fulfilled_on` lifecycle on `donation_pledge` rows with exact outstanding (`planned`) vs. fulfilled (`completed`) totals in `get_org_supporter_summary` (`aal2` financial-gated).
8. **Live Reliability Signals:** Compute per-person `attended_count`, `no_show_count`, `show_rate`, `is_repeat_volunteer`, and `last_attended_on` (distinct `shift_id`s) directly from `rsvps` with sample-size-safe sorting/filtering.

### 1.2 Explicit Non-Goals (Deferred by Design)
- **No Calling Engine (`call_scripts`, `call_sessions`, `call_queue_items`, `call_results`) Yet:** Belongs to **Batch C2**.
- **No CSV Import, Dedupe/Merge, Broadcast Email, or `/me` Self-Edit Yet:** Belongs to **Batch C3a**.
- **No Dynamic EAV Custom-Field Builder:** Typed columns cover the exact 5 organizer needs cleanly.
- **No Changes to `public_orgs`, `public_events`, `public_shifts`, or Zero-Friction Public RSVPs:** Public RSVP remains completely accountless.

---

## 2. Role, Capability & Privacy Matrix

*(Verified in Stage 1 `20261221000003_stage1_views_rls_grants.sql` + Batch C1 `20261229000001_batch_c1_supporter_crm.sql`: supporters exist only in server-only `public.person_accounts` with zero `memberships` rows, so PostgREST RLS on `people`, `rsvps`, `orgs`, `supporter_activities`, and all C1.5 tables returns **0 rows** to supporter sessions.)*

| Action / Resource | `supporter` (`person_accounts` only) | `organizer` (`aal1`+) | `organizer` + `can_call_time` (`aal2`) | `admin` (`aal2`) | `platform_admin` (`aal2`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Direct PostgREST `SELECT` on `people`, `rsvps`, `supporter_tags`, `person_tags`, `saved_segments`, `person_external_ids` | **Denied (0 rows)** | Non-financial rows (`van`/`action_network` IDs; non-financial segments) | All org rows | All org rows | All org rows |
| `/app/[orgSlug]/me` allowlisted projection | Own basic profile + RSVPs + `supporter_visible` activities (**never** tags, external IDs, `owner_person_id`, contactability flags, attribution, or `notes`) | Own linked `people` row | Own linked `people` row | Own linked `people` row | No |
| Manage Tags, Non-Financial Segments, Fields, Ownership, Set `do_not_call`/`do_not_contact`/`bad_*`, `van`/`action_network` IDs | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Read-only |
| Clear `do_not_call` or `do_not_contact` (`true` → `false`) | `403` | `403` | `403` | Yes (active org, audited) | `403` |
| Financial Segments, Pledge Fulfillment Totals, `actblue`/`ngp` External IDs | Hidden / `403` | Hidden (`NULL`) / `403` | Yes (active org) | Yes (active org) | Read-only |
| CSV Export (`/people/export.csv`) | `403` | `403` | `403` | Yes | `403` |

---

## 3. Database Schema & Migration (`supabase/migrations/20261230000001_batch_c1_5_crm_seams.sql`)

*(Verified prerequisites: `public.people` already has `UNIQUE (id, org_id)`, `CHECK (email = lower(email))`, and `people_org_email_idx`; `public.email_suppressions` has `email text PRIMARY KEY CHECK (email = lower(email))`; PostgreSQL 17 is running locally supporting column-scoped `ON DELETE SET NULL (col)`.)*

### 3.1 `public.people` Additions
```sql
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
```
- **Indexes on `public.people` (lean set to protect RSVP write speed):**
  - `CREATE UNIQUE INDEX people_org_referral_code_idx ON public.people (org_id, referral_code) WHERE referral_code IS NOT NULL;`
  - `CREATE INDEX people_org_source_idx ON public.people (org_id, source_code) WHERE source_code IS NOT NULL;`
  - `CREATE INDEX people_org_owner_next_action_idx ON public.people (org_id, owner_person_id, next_action_at) WHERE owner_person_id IS NOT NULL;`
  - `CREATE INDEX people_skills_gin_idx ON public.people USING GIN (skills);`
  - `CREATE INDEX people_availability_gin_idx ON public.people USING GIN (availability);`
  - `CREATE INDEX people_interests_gin_idx ON public.people USING GIN (interests);`
- **Staff-Removal Owner Cleanup Trigger:** `AFTER DELETE ON public.memberships` trigger clears `people.owner_person_id = NULL` for any `people` rows in `OLD.org_id` owned by a `person_id` linked to `OLD.user_id` via `person_accounts`.

### 3.2 `public.rsvps` Additions (Per-RSVP Attribution)
```sql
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
```

### 3.3 `public.supporter_activities` Addition (Bidirectional Pledge Fulfillment — Strict Order)
```sql
-- Step 1: Add nullable column
ALTER TABLE public.supporter_activities
  ADD COLUMN fulfilled_on date;

-- Step 2: Backfill any existing completed donation_pledge rows safely (clamped to org_today)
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
```

### 3.4 New Table: `public.person_external_ids` (Finance-Isolated)
```sql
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
  UNIQUE (org_id, person_id, system),
  UNIQUE (org_id, system, external_id),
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
```

### 3.5 New Tables: `public.supporter_tags`, `public.person_tags`, `public.saved_segments`
```sql
CREATE TABLE public.supporter_tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND length(slug) <= 48),
  color text NOT NULL DEFAULT '#5B3E8C' CHECK (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug),
  UNIQUE (id, org_id)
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
  UNIQUE (id, org_id),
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
```
- **RLS & Explicit Grants:** All 3 tables have `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT SELECT TO authenticated`, `GRANT ALL TO service_role`.
  - `supporter_tags`, `person_tags`: `private.is_platform_admin() OR private.user_org_role(org_id) IN ('admin', 'organizer')`.
  - `saved_segments`: `private.can_access_org_financials(org_id) OR (private.user_org_role(org_id) = 'organizer' AND requires_financial_access = false AND coalesce(filter_spec ->> 'activity_type', '') <> 'donation_pledge')`.

---

## 4. Shared Formulas, Canonical Segment Evaluator & Automated Email Enforcement

### 4.1 Contactability & Automated Email Pipeline Updates
- Live suppression join: `LEFT JOIN public.email_suppressions es ON es.email = p.email` (both columns enforce `CHECK (email = lower(email))` in Stage 1).
- Derived per-person flags:
  - `is_email_suppressed := (es.email IS NOT NULL)`
  - `is_contactable_email := (NOT p.do_not_contact) AND (NOT p.bad_email) AND (NOT p.reminders_opt_out) AND (NOT is_email_suppressed)` *(Note: `reminders_opt_out` is the existing Stage 1 supporter email opt-out toggle; SMS consent remains separate and deferred until SMS launches.)*
  - `is_contactable_phone := (NOT p.do_not_contact) AND (NOT p.do_not_call) AND (NOT p.bad_phone) AND (p.phone IS NOT NULL AND btrim(p.phone) <> '')`
- **Lapsed Exclusion:** `is_lapsed` excludes `p.do_not_contact = true` by default. Supporters with `reminders_opt_out = true` (and `do_not_contact = false`) remain included in `lapsed` with a `"No reminder emails"` badge (preserving C1).
- **Automated Reminders & Follow-Ups Enforcement:** Update `claim_due_reminders` (Stage 5) and `claim_due_followups` (Batch D) plus send-time checks in `src/lib/email/reminders.ts` and `src/lib/email/followups.ts` to require `p.do_not_contact = false AND p.bad_email = false`. Transactional confirmations and cancellations (`email_outbox`) triggered directly by the volunteer's own RSVP/manage action continue to send.

### 4.2 Reliability Signals (Consistent Contract)
Computed in `rsvp_agg` using distinct shifts (`rsvps_active_shift_person_idx` guarantees at most one active RSVP per `(shift_id, person_id)`):
- `attended_count`: `COUNT(DISTINCT r.shift_id) FILTER (WHERE r.status = 'attended')::int`
- `no_show_count`: `COUNT(DISTINCT r.shift_id) FILTER (WHERE r.status = 'no_show')::int`
- `show_rate`: `CASE WHEN (attended_count + no_show_count) > 0 THEN ROUND(attended_count::numeric / (attended_count + no_show_count), 4) ELSE NULL END`
- `is_repeat_volunteer`: `(attended_count >= 2)`
- `last_attended_on`: `MAX((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (WHERE r.status = 'attended')`
- **Sorting/Filtering Guard:** Filtering by `min_show_rate` or sorting by `show_rate` requires `(attended_count + no_show_count) >= 3` (falling back to `attended_count DESC` so a `1/1` doesn't outrank `19/20`).

### 4.3 Canonical SQL Segment Evaluator (`private.segment_matching_people`)
- Allowed keys in `filter_spec` (strictly validated in Zod AND inside SQL — any unknown key raises `22023`, never silently ignored):
  - `tag_ids` (array of up to 10 UUIDs; if any `tag_id` does not exist in `p_org_id`, evaluator fails closed and returns **0 rows**)
  - `activity_type` (`all | volunteer | attended | yard_sign | house_party | endorsement | donation_pledge | portal | lapsed`)
  - `lapsed_days` (`integer 7..365`, default `30`)
  - `source_code` (`string <= 64`)
  - `pipeline_stage` (`prospect | active | leader | inactive`)
  - `owner_person_id` (`uuid`; fails closed if not in `p_org_id`)
  - `ward_precinct` (`string <= 64`)
  - `preferred_language` (`string <= 32`)
  - `skill`, `availability`, `interest` (`string <= 40`, normalized lowercase)
  - `min_show_rate` (`number 0..1`, requires `attended + no_show >= 3`)
  - `repeat_only` (`boolean`)
  - `contactable_channel` (`any | email | phone` — **`all_including_dnc` is NOT allowed in `saved_segments`**; inspecting DNC/suppressed records is a view-only directory query param!)
- One SQL function `private.segment_matching_people(p_org_id uuid, p_filter_spec jsonb, p_can_financial boolean, p_include_dnc boolean DEFAULT false)` returns matching `person_id`s and is called by `list_org_supporters`, `list_saved_segments_with_counts`, Batch C2 calling queue population, and Batch C3a broadcasts. Downstream C2/C3a execution RPCs still re-verify live channel eligibility at execution time.

---

## 5. Server-Only RPC Contract (`service_role` only)

**Mandatory Migration Rule:** Whenever an existing RPC's parameter list changes (`create_supporter_person`, `update_supporter_person`, `create_supporter_activity`, `update_supporter_activity`, `get_org_supporter_summary`, `list_org_supporters`), the migration MUST `DROP FUNCTION` the exact prior Batch C1 signature before `CREATE FUNCTION`, then `REVOKE ALL FROM PUBLIC, anon, authenticated` and `GRANT EXECUTE TO service_role`.

All route handlers derive `(p_actor_user_id, p_actor_aal)` strictly from the verified server session (`resolveAuthState`), never from the request body, and every RPC independently verifies org membership, role, `can_call_time`, `aal2`, and active-org status in SQL using NULL-safe `coalesce(..., false)`.

1. **Updated `create_or_update_rsvp` (Same Signature — Reads Attribution from `p_person_input` JSONB):**
   - Sanitizes `source_code` (trim, strip control chars, truncate to 64, null if blank), `utm_source`/`utm_medium`/`utm_campaign` (strip control chars, truncate to 100), and `referral_code` (lowercase, regex check).
   - Resolves `referral_code` within `p_org_id` only; silently `NULL` on miss OR if resolved `referrer_person_id = v_person_id` (self-referral).
   - Sets `people` attribution **strictly on new `INSERT`** (`ON CONFLICT DO UPDATE` never touches `people` attribution); always records per-RSVP attribution on newly inserted `rsvps` rows.
2. **Updated `create_supporter_person` & `update_supporter_person`:**
   - Normalizes `skills`, `availability`, `interests` (trim, lowercase, dedupe, `1..40` chars, reject empty elements).
   - Validates `owner_person_id` is linked via `person_accounts` to an active staff `memberships` row (`admin`/`organizer`) in `p_org_id`.
   - Enforces **`admin (aal2)`-only** when clearing `do_not_call` or `do_not_contact` (`true` → `false`) and logs `supporter.contactability_updated` to `audit_log`.
   - Automatically resets `bad_phone = false` when `phone` changes to a new non-null value.
3. **Updated `create_supporter_activity` & `update_supporter_activity`:**
   - Accepts `p_fulfilled_on date DEFAULT NULL`. For `donation_pledge`: when `status = 'completed'`, defaults `fulfilled_on` to `occurred_on` if omitted (validating `<= org_today`); when `status IN ('planned', 'cancelled')`, forces `fulfilled_on = NULL`.
4. **Updated `get_org_supporter_summary` & `list_org_supporters`:**
   - `get_org_supporter_summary` returns `pledged_donors` (distinct people with `planned`), `fulfilled_donors` (distinct people with `completed`), `pledged_total_cents` (`SUM` of `planned`), `fulfilled_total_cents` (`SUM` of `completed`) — all `NULL` unless `actor_can_access_org_financials` (including read-only `platform_admin (aal2)`).
   - `list_org_supporters` delegates filter matching to `private.segment_matching_people`, supports `p_segment_id`, `p_include_dnc` (view-only), and `p_sort_by` (`last_engaged | show_rate | attended_count | next_action_at`).
5. **New RPCs:**
   - `upsert_person_external_id`, `delete_person_external_id` (`actblue`/`ngp` gated by `actor_can_access_org_financials`; maps `23505` to generic `409 external_id_conflict`).
   - `ensure_person_referral_code(p_org_id, p_actor_user_id, p_actor_aal, p_person_id, p_code)` + `rotate_person_referral_code` (`admin (aal2)` rotation/revocation; Route generates CSPRNG 10-char base32/alphanumeric code with retry on `23505`).
   - `create_supporter_tag`, `delete_supporter_tag` (blocks with `409 tag_in_use` if referenced by any `saved_segments` row), `set_person_tags` (concurrency-safe `pg_advisory_xact_lock` enforcing 50 tags/org, 20 tags/person).
   - `create_saved_segment`, `update_saved_segment`, `delete_saved_segment`, `list_saved_segments_with_counts` (`pg_advisory_xact_lock` enforcing 50 segments/org; re-derives `requires_financial_access` in SQL on every create/update; hides financial segments & counts from non-financial organizers).
   - `assign_supporter_owner_and_next_action` (validates staff-linked `owner_person_id`).
   - Updated `claim_due_reminders` & `claim_due_followups` (adds `AND p.do_not_contact = false AND p.bad_email = false`).

---

## 6. API & UI Surfaces

### 6.1 API Routes (`Cache-Control: no-store`, malformed JSON `400`, Zod `422`)
- `POST /api/public/rsvp` — passes sanitized optional `source_code`, `utm_*`, `referral_code` inside `p_person_input` to `create_or_update_rsvp`.
- `GET / POST /api/orgs/[orgSlug]/tags`, `DELETE /api/orgs/[orgSlug]/tags/[tagId]`
- `PUT /api/orgs/[orgSlug]/people/[personId]/tags`
- `PUT / DELETE /api/orgs/[orgSlug]/people/[personId]/external-ids`
- `POST /api/orgs/[orgSlug]/people/[personId]/referral-link` (plus `DELETE` / rotate for `admin (aal2)`)
- `PATCH /api/orgs/[orgSlug]/people/[personId]/assignment`
- `GET / POST /api/orgs/[orgSlug]/segments`, `PATCH / DELETE /api/orgs/[orgSlug]/segments/[segmentId]`
- `GET / POST /api/orgs/[orgSlug]/people`, `GET / PATCH /api/orgs/[orgSlug]/people/[personId]`, `POST / PATCH /api/orgs/[orgSlug]/people/[personId]/activities`
- `GET /api/orgs/[orgSlug]/people/export.csv` (`admin (aal2)` only; exports `source_code`, `ward_precinct`, `pipeline_stage`, `do_not_call`, `do_not_contact`, `bad_email`, `bad_phone`, `preferred_contact_method`, `van_id`, `actblue_id`, `action_network_id`, `ngp_id`, `attended_count`, `no_show_count`, `show_rate` — CSV-formula-sanitized across **every** string column!).

### 6.2 UI Surfaces
- **Public Event RSVP (`/[orgSlug]/events/[eventId]`):** Silently forwards `?ref=`, `?src=`, `?utm_source=`, `?utm_medium=`, `?utm_campaign=` on submit.
- **CRM Directory (`/app/[orgSlug]/people`):** Saved Segments bar with live counts + **"Save Segment"** modal (never saves DNC-override), filter bar (Tag, Source, Pipeline Stage, Owner, Ward/Precinct, Language, Skill/Availability/Interest, Repeat, Contactability + view-only `"Include DNC / suppressed"` audit toggle), Sort (`Last Engaged`, `Show Rate (3+ shifts)`, `Attended Shifts`, `Next Action Due`), inline quick-assign Owner & Next Action on Lapsed rows and Captain Candidates.
- **Supporter Profile (`/app/[orgSlug]/people/[personId]`):** Reliability strip, Contactability panel (with `"Admin required to clear DNC"` lock for organizers and authoritative `"Email Suppressed"` badge), Tags/Fields/Ownership/Attribution card, External IDs card (`actblue`/`ngp` shown only to `aal2` financial users), **"Copy Referral Link"** button, and Pledge Fulfillment (`Pledged` / `Fulfilled` + `fulfilled_on` / `Lapsed`).

---

## 7. Staged Antigravity Implementation Plan (5 Stages)

- **Stage C1.5-1 — Migration, Types & DB/RLS/RPC Tests:**
  - `supabase/migrations/20261230000001_batch_c1_5_crm_seams.sql` (explicit `DROP FUNCTION` for changed C1 RPCs, `saved_segments_org_name_idx`, `person_external_ids`, ordered `fulfilled_on` backfill + bidirectional CHECK, staff-owner trigger, `claim_due_reminders`/`claim_due_followups` DNC/bad_email filters), regenerate `database.types.ts`, update Stage 7 audit counts, add `tests/db/batch-c1-5-schema-rls.test.ts` (direct PostgREST 0-row tests for supporters on `people`/`rsvps`/all new tables; `actblue`/`ngp` financial isolation; financial segment tampering blocked; missing tag fails closed; tag-in-use `409`; concurrent tag/segment limits; self-referral & oversized UTM RSVP resilience; DNC blocks reminders/follow-ups).
- **Stage C1.5-2 — Validation & Tags / Segments / External IDs / Referral / Attribution APIs:**
  - Extend `src/lib/validation/supporters.ts`, wire attribution in `POST /api/public/rsvp`, update send-time DNC/bad_email checks in `reminders.ts`/`followups.ts`, add Tags, Segments, External IDs, Referral Link, and Assignment routes + unit & integration tests.
- **Stage C1.5-3 — Upgraded CRM Directory, Profile, Pledge Fulfillment & CSV Export APIs:**
  - Upgrade `/people`, `/people/[personId]`, `/activities`, and `/people/export.csv` (formula-injection tests across all string columns including `source_code`, UTMs, ward, external IDs, names) + full RBAC/MFA/financial-isolation integration tests.
- **Stage C1.5-4 — UI (Saved Segments, Filters, Reliability, Contactability, Ownership, External IDs, Public Attribution):**
  - Wire URL param capture on public RSVP page; upgrade `/people`, `/people/[personId]`, and Captain Candidates quick-assign; verify `typecheck`, `lint`, and `next build`.
- **Stage C1.5-5 — Final Batch C1.5 Acceptance & Full Regression Gate:**
  - `tests/integration/batch-c1-5/stage-c1-5-5-acceptance.test.ts` (end-to-end referral RSVP + non-poisoning of existing person; self-referral & oversized UTMs succeed; DNC suppresses reminders/follow-ups while transactional confirmation still sends; financial isolation across segments, `actblue`/`ngp` IDs, and pledged-vs-fulfilled totals; `/me` non-leakage; missing tag matches 0 rows), `supabase db reset --local && npm run db:types:check && npm run db:reset:demo`, `typecheck`, `lint`, `build`, and full Vitest suite solo.
