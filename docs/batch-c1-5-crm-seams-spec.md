# Batch C1.5 Build Spec: Supporter CRM Seams (Attribution, Segments, Fields, Ownership, Contactability, External IDs, Pledge Fulfillment & Reliability)

**Version:** 1.0 (Draft for Model Council Audit)  
**Target Repo:** `AllPolitics` (`/Users/everettanderson/development/AllPolitics/`)  
**Depends On:** V0.1 Core (Stages 1–7), Batch A (Win Plan & Field Log), Batch D (Email Templates, Follow-Ups & Weekly Digest), Batch C1 (Supporter CRM & Progressive Supporter Access — `9eedbe3`)  
**Design Philosophy:** Close the 8 remaining Supporter CRM structural seams right after Batch C1—before Relationship Calling (Batch C2), Import/Broadcast (Batch C3a), Events Power Pack (Batch C3b), and Voter Outreach (Batch B) build on top of `people`. Every column and table is designed to be multi-tenant safe, zero-leakage for financial/supporter boundaries, and immediately AI- & experiment-ready.

*(Note: Requirement #9 from the gap analysis — nullable `created_by_person_id` on `public.supporter_activities` — already shipped in Batch C1 `20261229000001_batch_c1_supporter_crm.sql`.)*

---

## 1. Objectives & Explicit Non-Goals

### 1.1 Objectives (8 CRM Seams)
1. **Source Attribution & Referral Links:** Capture `source_code`, `utm_source`, `utm_medium`, `utm_campaign`, and `referrer_person_id` on public RSVPs (`rsvps` + first-touch attribution on `people`) and manual supporter creation. Support org-scoped per-organizer/host referral links (`?ref=<referral_code>&src=...&utm_...`), display on Supporter Profile, and filter in the CRM directory.
2. **Tags & Reusable Saved Segments:** Add org-scoped `supporter_tags`, `person_tags` (many-to-many), and `saved_segments` (structured filter JSON: tags, activity types, lapsed days, source, pipeline stage, contactability, reliability) with live supporter counts. Segments are directly reusable as Batch C2 call lists and Batch C3a broadcast audiences.
3. **Structured Supporter Profile Fields (Typed Columns, Zero EAV Bloat):** Add first-class typed columns on `people` for `ward_precinct`, `preferred_language`, `skills text[]`, `availability text[]`, and `interests text[]`—all filterable in the directory with fast B-tree/GIN indexes.
4. **Ownership, Pipeline Stage & Next Action:** Add `owner_person_id`, `next_action_at`, and `pipeline_stage` (`prospect`, `active`, `leader`, `lapsed`, `inactive`) on `people`. Surface assignment controls directly on the Supporter Profile, Lapsed view, and Captain Candidates list.
5. **Full Contactability & Live Suppression Sync:** Add `do_not_call`, `do_not_contact`, `bad_email`, `bad_phone`, and `preferred_contact_method` on `people`, joined live against `public.email_suppressions` (`hard_bounce` / `complaint`). Lapsed and callable/contactable segment queries exclude `do_not_contact` and suppressed records by default (with explicit toggle to inspect excluded records).
6. **External System IDs:** Add nullable `van_id`, `actblue_id`, `action_network_id`, and `ngp_id` on `people` with per-org partial `UNIQUE` indexes (`WHERE col IS NOT NULL`). Display on Supporter Profile and include in `admin` CSV export (`/api/orgs/[orgSlug]/people/export.csv`).
7. **Pledge Fulfillment Tracking:** Preserve Batch C1's `supporter_activities.status` (`planned` = Pledged, `completed` = Fulfilled, `cancelled` = Lapsed) and add nullable `fulfilled_on date` for `donation_pledge` rows. Upgrade `get_org_supporter_summary` to return `pledged_total_cents`, `fulfilled_total_cents`, `pledged_donors`, and `fulfilled_donors` (all `NULL` unless actor passes `actor_can_access_org_financials` at `aal2`).
8. **Live Reliability Signals:** Compute per-person `attended_count`, `no_show_count`, `show_rate` (`attended / (attended + no_show)` when denominator > 0, else `NULL`), `is_repeat` (`attended_count >= 2`), and `last_attended_on` directly from `rsvps` in `list_org_supporters` and Supporter Profile, with directory sorting and filtering.

### 1.2 Explicit Non-Goals (Deferred by Design)
- **No Calling Engine (`call_scripts`, `call_sessions`, `call_queue_items`, `call_results`) Yet:** Belongs to **Batch C2**.
- **No CSV Import, Dedupe/Merge, Broadcast Email, or `/me` Self-Edit Yet:** Belongs to **Batch C3a**.
- **No Dynamic Custom-Field Schema Builder (EAV):** Typed columns cover the exact 5 organizer needs cleanly without query-planner or indexing degradation.
- **No Changes to `public_orgs`, `public_events`, `public_shifts`, or Zero-Friction Public RSVPs:** Public RSVP remains completely accountless; attribution params are optional and validated silently (invalid/unknown `?ref=` never blocks an RSVP!).

---

## 2. Role, Capability & Privacy Matrix

| Action / Resource | `supporter` (`person_accounts` only) | `organizer` (`aal1`+) | `organizer` + `can_call_time` (`aal2`) | `admin` (`aal2`) | `platform_admin` (`aal2`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Direct PostgREST `SELECT` on `supporter_tags`, `person_tags`, `saved_segments` | **Denied (0 rows)** | Non-financial rows | All org rows | All org rows | All org rows |
| `/app/[orgSlug]/me` allowlisted projection | Own basic profile + RSVPs + `supporter_visible` activities (**never** tags, external IDs, `owner_person_id`, `bad_email`, `do_not_contact`, or `notes`) | Own linked `people` row | Own linked `people` row | Own linked `people` row | No |
| Manage Tags, Segments, Fields, Ownership, Contactability, External IDs | `403` | Yes (active org; cannot create/read financial-filtered segments) | Yes (active org, incl. financial segments) | Yes (active org) | Read-only |
| Pledge Fulfillment Totals & `fulfilled_on` updates | Hidden / `403` | Hidden (`NULL`) / `403` | Yes (active org) | Yes (active org) | Read-only |
| CSV Export (`/people/export.csv`, now incl. External IDs & attribution) | `403` | `403` | `403` | Yes | `403` |

---

## 3. Database Schema & Migration (`supabase/migrations/20261230000001_batch_c1_5_crm_seams.sql`)

### 3.1 `public.people` Additions
```sql
ALTER TABLE public.people
  -- 1. Attribution & referral code
  ADD COLUMN source_code text CHECK (source_code IS NULL OR (length(trim(source_code)) BETWEEN 1 AND 64)),
  ADD COLUMN utm_source text CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  ADD COLUMN utm_medium text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  ADD COLUMN utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  ADD COLUMN referrer_person_id uuid,
  ADD COLUMN referral_code text CHECK (referral_code IS NULL OR referral_code ~ '^[a-z0-9]{6,24}$'),

  -- 3. Structured supporter fields (typed, indexed)
  ADD COLUMN ward_precinct text CHECK (ward_precinct IS NULL OR char_length(ward_precinct) <= 64),
  ADD COLUMN preferred_language text CHECK (preferred_language IS NULL OR char_length(preferred_language) <= 32),
  ADD COLUMN skills text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 20),
  ADD COLUMN availability text[] NOT NULL DEFAULT '{}' CHECK (cardinality(availability) <= 14),
  ADD COLUMN interests text[] NOT NULL DEFAULT '{}' CHECK (cardinality(interests) <= 20),

  -- 4. Ownership, pipeline & next action
  ADD COLUMN owner_person_id uuid,
  ADD COLUMN next_action_at date,
  ADD COLUMN pipeline_stage text NOT NULL DEFAULT 'prospect' CHECK (
    pipeline_stage IN ('prospect', 'active', 'leader', 'lapsed', 'inactive')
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

  -- 6. External system IDs
  ADD COLUMN van_id text CHECK (van_id IS NULL OR (length(trim(van_id)) BETWEEN 1 AND 64)),
  ADD COLUMN actblue_id text CHECK (actblue_id IS NULL OR (length(trim(actblue_id)) BETWEEN 1 AND 64)),
  ADD COLUMN action_network_id text CHECK (action_network_id IS NULL OR (length(trim(action_network_id)) BETWEEN 1 AND 64)),
  ADD COLUMN ngp_id text CHECK (ngp_id IS NULL OR (length(trim(ngp_id)) BETWEEN 1 AND 64)),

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
```

**Partial Unique & Filter Indexes on `public.people`:**
```sql
CREATE UNIQUE INDEX people_org_referral_code_idx
  ON public.people (org_id, referral_code) WHERE referral_code IS NOT NULL;
CREATE UNIQUE INDEX people_org_van_id_idx
  ON public.people (org_id, van_id) WHERE van_id IS NOT NULL;
CREATE UNIQUE INDEX people_org_actblue_id_idx
  ON public.people (org_id, actblue_id) WHERE actblue_id IS NOT NULL;
CREATE UNIQUE INDEX people_org_action_network_id_idx
  ON public.people (org_id, action_network_id) WHERE action_network_id IS NOT NULL;
CREATE UNIQUE INDEX people_org_ngp_id_idx
  ON public.people (org_id, ngp_id) WHERE ngp_id IS NOT NULL;

CREATE INDEX people_org_source_idx ON public.people (org_id, source_code) WHERE source_code IS NOT NULL;
CREATE INDEX people_org_owner_next_action_idx ON public.people (org_id, owner_person_id, next_action_at);
CREATE INDEX people_org_ward_precinct_idx ON public.people (org_id, lower(ward_precinct)) WHERE ward_precinct IS NOT NULL;
CREATE INDEX people_skills_gin_idx ON public.people USING GIN (skills);
CREATE INDEX people_availability_gin_idx ON public.people USING GIN (availability);
CREATE INDEX people_interests_gin_idx ON public.people USING GIN (interests);
```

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
- **First-Touch Policy on Public RSVP:** `create_public_rsvp` always stores attribution on the new `rsvps` row. On `people`, it sets `source_code`/`utm_*`/`referrer_person_id` only if the `people` row is newly created (or currently `NULL` — never overwrites an existing supporter's original acquisition source). Unknown or invalid `ref` codes silently resolve to `NULL` so a typo in a shared link never blocks a volunteer RSVP.

### 3.3 `public.supporter_activities` Addition (Pledge Fulfillment)
```sql
ALTER TABLE public.supporter_activities
  ADD COLUMN fulfilled_on date,
  ADD CONSTRAINT supporter_activities_fulfilled_on_check CHECK (
    (activity_type = 'donation_pledge' AND (status <> 'completed' OR fulfilled_on IS NOT NULL))
    OR (activity_type <> 'donation_pledge' AND fulfilled_on IS NULL)
  );
```
- **Semantic Mapping (100% Backward-Compatible with Batch C1):**
  - `activity_type = 'donation_pledge'`: `status = 'planned'` → **Pledged** (`occurred_on` = pledged date), `status = 'completed'` → **Fulfilled** (`fulfilled_on` = fulfilled date, `<= org_today`), `status = 'cancelled'` → **Lapsed**.
  - Migration includes an idempotent backfill `UPDATE public.supporter_activities SET fulfilled_on = occurred_on WHERE activity_type = 'donation_pledge' AND status = 'completed' AND fulfilled_on IS NULL;` before adding the CHECK constraint so existing rows never break.

### 3.4 New Tables: `public.supporter_tags`, `public.person_tags`, `public.saved_segments`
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
  filter_spec jsonb NOT NULL,
  requires_financial_access boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (org_id, lower(name))
);

CREATE INDEX saved_segments_org_idx ON public.saved_segments (org_id, created_at DESC);

CREATE TRIGGER trg_saved_segments_updated_at
  BEFORE UPDATE ON public.saved_segments
  FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();
```
- **RLS & Explicit Grants on all 3 tables:**
  - `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT SELECT TO authenticated`, `GRANT ALL TO service_role`.
  - `supporter_tags`, `person_tags`: `SELECT` for `private.is_platform_admin() OR private.user_org_role(org_id) IN ('admin', 'organizer')`.
  - `saved_segments`: `SELECT` for `private.can_access_org_financials(org_id) OR (private.user_org_role(org_id) = 'organizer' AND requires_financial_access = false)`.
  - Supporters (`person_accounts` only): **0 rows**.

---

## 4. Shared Contactability, Segment Evaluation & Reliability Formulas

### 4.1 Contactability & Default Exclusions
- Live email suppression check joins `public.email_suppressions es ON es.email = p.email` (`is_email_suppressed := (es.email IS NOT NULL)`).
- Derived flags returned per supporter:
  - `is_email_suppressed` (boolean from `email_suppressions`)
  - `is_contactable_email := (NOT p.do_not_contact) AND (NOT p.bad_email) AND (NOT p.reminders_opt_out) AND (NOT is_email_suppressed)`
  - `is_contactable_phone := (NOT p.do_not_contact) AND (NOT p.do_not_call) AND (NOT p.bad_phone) AND (p.phone IS NOT NULL AND btrim(p.phone) <> '')`
- **Lapsed Default Exclusion:** `is_lapsed` now excludes `p.do_not_contact = true` by default (and when `p_exclude_uncontactable = true` [default], also excludes records where *both* email and phone are unusable/suppressed). Organizers can toggle "Include DNC / suppressed" in the CRM directory to audit excluded records.

### 4.2 Reliability Signals (Computed Live from `rsvps`)
In `rsvp_agg` (shared by `list_org_supporters` and Supporter Profile):
- `attended_rsvp_count`: `COUNT(*) FILTER (WHERE r.status = 'attended')`
- `no_show_rsvp_count`: `COUNT(*) FILTER (WHERE r.status = 'no_show')`
- `show_rate`: `CASE WHEN (attended + no_show) > 0 THEN ROUND(attended::numeric / (attended + no_show), 4) ELSE NULL END`
- `is_repeat_volunteer`: `(attended_rsvp_count >= 2)`
- `last_attended_on`: `MAX((s.starts_at AT TIME ZONE v_org_tz)::date) FILTER (WHERE r.status = 'attended')`

### 4.3 Reusable `saved_segments.filter_spec` Schema (Shared with C2 Calling & C3a Broadcast)
Validated strictly via Zod on write AND re-validated inside SQL (`evaluate_segment_supporters` / `list_org_supporters`):
```json
{
  "tag_ids": ["uuid"],
  "activity_type": "all | volunteer | attended | yard_sign | house_party | endorsement | donation_pledge | portal | lapsed",
  "lapsed_days": 30,
  "source_code": "string | null",
  "pipeline_stage": "prospect | active | leader | lapsed | inactive | null",
  "owner_person_id": "uuid | null",
  "ward_precinct": "string | null",
  "preferred_language": "string | null",
  "skill": "string | null",
  "availability": "string | null",
  "interest": "string | null",
  "min_show_rate": 0.5,
  "repeat_only": false,
  "contactable_channel": "any | email | phone | all_including_dnc"
}
```
- **Financial Isolation Guard:** If `filter_spec->>'activity_type' = 'donation_pledge'`, the RPC sets `requires_financial_access = true` and requires `actor_can_access_org_financials(org_id, actor_user_id, actor_aal)` to create, edit, list, or count that segment!

---

## 5. Server-Only RPCs (`service_role` only)

All new and updated RPCs revoke `PUBLIC, anon, authenticated`, grant `EXECUTE` strictly to `service_role`, use NULL-safe `coalesce(..., false)` authorization checks, and write scrubbed `audit_log` entries:

1. **Updated Existing RPCs:**
   - `create_public_rsvp`: add optional attribution params (`p_source_code`, `p_utm_source`, `p_utm_medium`, `p_utm_campaign`, `p_referral_code`); resolve `p_referral_code` → `referrer_person_id` within `p_org_id` (silently `NULL` on miss); store on `rsvps` and first-touch on `people`.
   - `create_supporter_person` & `update_supporter_person`: accept optional attribution, typed fields (`ward_precinct`, `preferred_language`, `skills`, `availability`, `interests`), ownership (`owner_person_id`, `next_action_at`, `pipeline_stage`), contactability (`do_not_call`, `do_not_contact`, `bad_email`, `bad_phone`, `preferred_contact_method`), and external IDs (`van_id`, `actblue_id`, `action_network_id`, `ngp_id`), mapping unique violations cleanly (`409` with specific constraint code).
   - `create_supporter_activity` & `update_supporter_activity`: accept `p_fulfilled_on` for `donation_pledge` (validating `fulfilled_on <= org_today` when `status = 'completed'`).
   - `get_org_supporter_summary`: append `fulfilled_donors`, `pledged_total_cents`, `fulfilled_total_cents` (`NULL` unless financially authorized at `aal2`), and respect default DNC exclusion on `lapsed_count`.
   - `list_org_supporters`: accept filter object / params (`p_tag_id`, `p_segment_id`, `p_source_code`, `p_pipeline_stage`, `p_owner_person_id`, `p_ward_precinct`, `p_preferred_language`, `p_skill`, `p_availability`, `p_interest`, `p_repeat_only`, `p_contactable_channel`, `p_sort_by`), and return reliability signals, contactability flags, tags, source, ownership, and `next_action_at`.
2. **New RPCs:**
   - `ensure_person_referral_code(p_org_id, p_actor_user_id, p_actor_aal, p_person_id)` — generates/returns an org-unique lowercase alphanumeric referral code (`8–12` chars) for an organizer or host.
   - `create_supporter_tag`, `delete_supporter_tag`, `set_person_tags` (max 50 tags/org, 20 tags/person).
   - `create_saved_segment`, `update_saved_segment`, `delete_saved_segment`, `list_saved_segments_with_counts` (evaluates live counts in SQL, hiding `requires_financial_access = true` segments from non-financial organizers).
   - `assign_supporter_owner_and_next_action(p_org_id, p_actor_user_id, p_actor_aal, p_person_id, p_owner_person_id, p_next_action_at, p_pipeline_stage)` — lightweight single-click RPC for Lapsed view and Captain Candidates list.

---

## 6. API & UI Surfaces

### 6.1 API Routes (All `Cache-Control: no-store`, malformed JSON `400`, Zod `422`)
- `POST /api/public/rsvp` (extended): reads optional `source_code`, `utm_source`, `utm_medium`, `utm_campaign`, `referral_code` from body (populated by client from URL query params).
- `GET / POST /api/orgs/[orgSlug]/tags`, `DELETE /api/orgs/[orgSlug]/tags/[tagId]`
- `PUT /api/orgs/[orgSlug]/people/[personId]/tags`
- `POST /api/orgs/[orgSlug]/people/[personId]/referral-link` (calls `ensure_person_referral_code`, returns org event referral URL)
- `PATCH /api/orgs/[orgSlug]/people/[personId]/assignment` (quick owner / `next_action_at` / `pipeline_stage` update)
- `GET / POST /api/orgs/[orgSlug]/segments`, `PATCH / DELETE /api/orgs/[orgSlug]/segments/[segmentId]`
- `GET /api/orgs/[orgSlug]/people` & `GET / PATCH /api/orgs/[orgSlug]/people/[personId]` (extended with all C1.5 fields & filters)
- `GET /api/orgs/[orgSlug]/people/export.csv` (`admin (aal2)` only; extended to include `source_code`, `ward_precinct`, `pipeline_stage`, `do_not_call`, `do_not_contact`, `van_id`, `actblue_id`, `action_network_id`, `ngp_id`, `attended_count`, `no_show_count`, `show_rate` — CSV-formula-sanitized!).

### 6.2 UI Surfaces
- **Public Event RSVP Page (`/[orgSlug]/events/[eventId]`):** Silently captures `?ref=`, `?src=`, `?utm_source=`, `?utm_medium=`, `?utm_campaign=` from the URL and forwards them on RSVP submission (zero UI clutter, zero login wall).
- **CRM Directory (`/app/[orgSlug]/people`):**
  - Left/top **Saved Segments** bar with live counts + **"Save Current View as Segment"** modal.
  - Filter bar for Tag, Source, Pipeline Stage, Owner, Ward/Precinct, Language, Skill/Availability/Interest, Repeat Volunteers, Contactability (`Exclude DNC/suppressed` on by default), and Sort (`Last Engaged`, `Show Rate`, `Attended Shifts`, `Next Action Due`).
  - Inline quick-assign Owner & Next Action popover on Lapsed rows and on the Overview/Win Plan **Captain Candidates** list.
- **Supporter Profile (`/app/[orgSlug]/people/[personId]`):**
  - **Reliability Strip:** Attended, No-Shows, Show Rate %, Repeat badge, Last Attended date.
  - **Contactability Panel:** `Do Not Call`, `Do Not Contact`, `Bad Email`, `Bad Phone`, Email Suppressed (read-only synced badge), Preferred Contact Method, Preferred Language.
  - **Tags, Fields, Ownership & Attribution Card:** Manage tags, Ward/Precinct, Skills/Availability/Interests, Owner, Pipeline Stage, Next Action date, Source/UTMs/Referrer, External IDs (`VANID`, `ActBlue`, `ActionNetwork`, `NGP`), and **"Copy Referral Link"** button.
  - **Pledge Fulfillment:** `donation_pledge` form/edit supports `Pledged` / `Fulfilled` (+ `fulfilled_on`) / `Lapsed`, and directory summary distinguishes Pledged vs. Fulfilled totals (`aal2` financial-gated).

---

## 7. Staged Antigravity Implementation Plan (5 Stages)

- **Stage C1.5-1 — Migration, Types & DB/RLS/RPC Tests:**
  - `supabase/migrations/20261230000001_batch_c1_5_crm_seams.sql`, regenerate `database.types.ts`, update Stage 7 table/RPC counts, add `tests/db/batch-c1-5-schema-rls.test.ts` (direct PostgREST zero-access tests for supporters, financial segment isolation, external-ID per-org uniqueness, `fulfilled_on` constraint + backfill, reliability math, `email_suppressions` join, `referral_code` first-touch attribution).
- **Stage C1.5-2 — Validation & Tags / Segments / Attribution / Referral APIs:**
  - Extend `src/lib/validation/supporters.ts`, add Tags + Segments + Referral Link + Assignment routes, extend `POST /api/public/rsvp` attribution capture, + unit & integration tests.
- **Stage C1.5-3 — Upgraded CRM Directory, Profile, Pledge Fulfillment & CSV Export APIs:**
  - Upgrade `GET/POST /people`, `GET/PATCH /people/[personId]`, `/activities` (`fulfilled_on`), and `GET /people/export.csv` (with CSV formula-injection tests on External IDs/source/ward), + full RBAC/MFA/financial-isolation integration tests.
- **Stage C1.5-4 — UI (Saved Segments, Filters, Reliability, Contactability, Ownership, External IDs, Public Attribution):**
  - Wire URL param capture on public RSVP page; upgrade `/people`, `/people/[personId]`, and Captain Candidates quick-assign; verify `typecheck`, `lint`, and `next build`.
- **Stage C1.5-5 — Final Batch C1.5 Acceptance & Full Regression Gate:**
  - `tests/integration/batch-c1-5/stage-c1-5-5-acceptance.test.ts` (end-to-end referral RSVP attribution, saved segment live counts + financial isolation, DNC/suppression default exclusion, pledge pledged-vs-fulfilled totals, `/me` non-leakage of tags/external IDs/contactability flags), `supabase db reset --local && npm run db:types:check && npm run db:reset:demo`, `typecheck`, `lint`, `build`, and full Vitest suite solo.
