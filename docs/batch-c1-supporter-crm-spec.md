# Batch C1 Build Spec: Supporter CRM, Unified Profile & Progressive Supporter Access

**Version:** 1.1 (Council-Audited & Hardened — Ready for Final Sign-Off / Freeze)  
**Target Repo:** `AllPolitics` (`/Users/everettanderson/development/AllPolitics/`)  
**Depends On:** V0.1 Core (Stages 1–7), Batch A (Win Plan & Field Log), Batch D (Email Templates, Follow-Ups & Weekly Digest)  
**Design Philosophy:** Lean, additive, multi-tenant Postgres foundation that turns `people` into the campaign's unified capacity pool (time + money) with 3 simple access levels, zero friction on public RSVPs, zero PostgREST column leakage, and clean seams for Batch C2 (Relationship Calling: Volunteer Calls & Call Time), Voter Contact, and Field Experiments.

---

## Changelog (v1.0 → v1.1 — Model Council Findings Resolved)

1. **Replaced `memberships.role = 'supporter'` with server-only `public.person_accounts(org_id, person_id, user_id)` (Model 1 Critical/High, Model 2 C1/L2, Model 3 #1/#10):**
   - Keeps `public.memberships` strictly staff-only (`admin`, `organizer`)—zero risk of staff-invite collisions, zero orphan supporter memberships when a `people` row is deleted (`ON DELETE CASCADE`), and zero regressions on existing `memberships` queries/guards.
   - Grants **zero** authenticated `SELECT` policies to supporters on `public.people`, `public.rsvps`, `public.orgs`, `public.memberships`, or `public.supporter_activities`, completely eliminating PostgREST column leakage of `people.notes`, `unsubscribe_token_hash`, and `supporter_activities.notes`. `/app/[orgSlug]/me` and `GET /api/orgs/[orgSlug]/me` read via `service_role` with an explicit allowlisted column projection.
2. **Explicit RLS + Grant Revocation on All New Tables (Model 1 #1, Model 2 C1):**
   - `public.person_accounts`: `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated` (server-only).
   - `public.supporter_activities`: `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, then `GRANT SELECT TO authenticated` (staff-only RLS policy, never supporter).
3. **Post-Verification Account Linking Only — Zero Pre-Hijacking (Model 1 #4/#5, Model 2 C2, Model 3 #2):**
   - Removed `admin.createUser({ email_confirm: true })` and removed request-time linking.
   - `POST /api/orgs/[orgSlug]/supporter-access` enforces Turnstile (`src/lib/turnstile.ts`) + atomic `rate_limits` (per-IP & per `(org_id, email_hash)`), returns the generic `200` message, and triggers `signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: "${APP_BASE_URL}/auth/confirm?next=/app/${org.slug}/me" } })` only when an active org has a matching `people` row.
   - Linking happens strictly inside **`POST /auth/confirm`** (`src/app/auth/confirm/route.ts`) **after** `verifyOtp` succeeds, via `link_verified_person_accounts(user_id, verified_email)`—automatically linking both supporters and staff (`admin`/`organizer`) whose confirmed email matches a `people` row. Conflicts fail closed with `audit_log` and never overwrite an existing link.
4. **In-RPC Financial Authorization, `staff_only` Default & Zero Date-Leakage Side Channels (Model 1 #3/#7, Model 2 C3/H4/H6, Model 3 #4/#6):**
   - Removed caller-supplied `p_include_financial` trust boolean. Every CRM read and write RPC accepts verified `(p_actor_user_id, p_actor_aal)` and derives org membership, role, `can_call_time`, and `aal2` inside SQL.
   - `update_supporter_activity` and `delete_supporter_activity` load the stored row first and check authorization against **both** the stored and new `activity_type`, `org_id`, and `person_id`.
   - `supporter_activities.visibility` defaults to `'staff_only'` (and `donation_pledge` is strictly `'staff_only'` unless explicitly opted in; `supporter_activities.notes` is never returned to `/me`).
   - `donation_pledge` rows are **excluded** from `last_engaged_on` and `lapsed_count` so hidden financial activity can never leak via engagement timestamps.
5. **Per-Org Financial MFA Gate (Model 2 M1, Model 3 #3):**
   - `resolveAuthState.requiresMfa` stays unchanged (`isPlatformAdmin || admin` only). An `organizer` with `can_call_time = true` continues doing normal field ops at `aal1` (including in unrelated orgs) and is gated for `aal2` specifically on financial (`donation_pledge`) surfaces and actions.
6. **Dropped Denormalized `people.last_contacted_at` & Unified SQL Lapsed/Engagement Definition (Model 1 #8/#9, Model 2 H1/H2/H5, Model 3 #7/#8/#9):**
   - "Mark Contacted Today" simply inserts a completed `outreach_touch` activity (`occurred_on = org_today`), eliminating stale/drift bugs on edit/delete.
   - Added `list_org_supporters` SQL RPC with pre-aggregated CTEs (`rsvp_agg`, `activity_agg`, `account_agg`), distinct person-level filters, `COUNT(*) OVER()` pagination, and `CREATE INDEX rsvps_org_person_idx ON public.rsvps (org_id, person_id)`.
   - Shared single org-local date lapsed formula across summary, directory, and profile; upcoming confirmed RSVPs count as engaged (not lapsed); `reminders_opt_out = true` remains included in lapsed with a `"No reminder emails"` badge.
7. **Tightened Data & Seam Constraints (Model 2 H3/M2, Model 3 Low):**
   - Verified baseline prerequisites in Stage 1 migration (`people` already has `UNIQUE (id, org_id)` and `people_org_email_idx ON (org_id, lower(email))`; PostgreSQL 15+ supports `ON DELETE SET NULL (col)` — already used on `notification_log`).
   - `donation_pledge` requires `amount_cents IS NOT NULL`; `completed` activities forbid future `occurred_on > org_today`; profile timeline is bounded (`LIMIT 50` + cursor/offset); added nullable `created_by_person_id` on `supporter_activities` for future staff/supporter attribution.

---

## 1. Objectives & Explicit Non-Goals

### 1.1 Objectives
1. **Unified Campaign Identity (`people` ↔ `person_accounts`):** Link any verified `auth.users` account (`admin`, `organizer`, or `supporter`) to their `people` row per org via server-only `public.person_accounts` so everyone shares the same underlying history and future goal infrastructure, while `platform_admin` stays outside `people` and `public.memberships` stays strictly staff-only.
2. **3-Tier Access Model + Single Capability Flag:**
   - **All Access (`admin` + `aal2`):** Full org control, deletions, CSV exports, financial/pledge records, and team capabilities.
   - **Limited Access (`organizer`):** Day-to-day field operations plus Supporter CRM read/search, manual supporter creation, and non-financial activity logging. *(Explicit policy decision: opening `/app/[orgSlug]/people` to `organizer` expands non-financial supporter PII visibility for field ops; `DELETE`, full CSV export, and `donation_pledge` remain restricted.)* An optional boolean flag `memberships.can_call_time` (gated per-org by `aal2`) grants an organizer access to `donation_pledge` records (and Batch C2 Call Time) without role proliferation.
   - **Self-Only (`supporter` — `person_accounts` row with no staff `memberships` row):** Low-friction passwordless magic-link sign-in; zero PostgREST table access; `/app/[orgSlug]/me` serves an explicit allowlisted projection of their own profile, RSVPs, and `supporter_visible` activities. Public RSVPs remain 100% zero-friction.
3. **Supporter Activities & Breakdown:** Track non-shift campaign participation (`yard_sign`, `house_party`, `donation_pledge`, `endorsement`, `outreach_touch`, `custom`) alongside `rsvps` in a unified timeline and campaign-level distinct-person totals broken down by engagement type.
4. **Live "Lapsed / Needs Follow-Up" View (Zero New Cron Jobs):** Surface supporters who haven't been engaged in `N` days (default `30`, clamped `7..365`) via a live SQL query shared across summary, directory, and profile.

### 1.2 Explicit Non-Goals (Deferred by Design)
- **No Calling Engine Yet:** `scripts`, `call_sessions`, `call_queue_items`, and `call_results` (Volunteer Calls + Call Time) belong to **Batch C2**. *(C2 may add narrow columns like `do_not_call` to `people` if needed.)*
- **No Voter Contact / CSV Voter-File Ingestion:** Belongs to the Voter Contact batch.
- **No Payment Processing or FEC/State Compliance Filing:** `donation_pledge` tracks pledged/self-reported amounts and links to `orgs.external_donate_url` only.
- **No Heavy Gamification Engine Yet:** No badges, streaks, leaderboards, or automated nudges in C1; `/app/[orgSlug]/me` ships clean personal history and counts.
- **No Automated Lapsed-Supporter Emails or SMS:** Lapsed supporters are surfaced live in the CRM UI; SMS remains parked.
- **No Custom Role/ACL Matrix UI:** Strictly 3 access levels + `can_call_time` boolean.

---

## 2. Role, Capability & MFA Matrix

| Action / Resource | `supporter` (`person_accounts` only) | `organizer` (`aal1`+) | `organizer` + `can_call_time` (`aal1`) | `organizer` + `can_call_time` (`aal2`) | `admin` (`aal2`) | `platform_admin` (`aal2`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Public RSVP / Magic Manage Link | Yes (no login) | Yes | Yes | Yes | Yes | Yes |
| `/app/[orgSlug]/me` & `GET /api/orgs/[orgSlug]/me` | Own allowlisted projection | Own linked `people` row | Own linked `people` row | Own linked `people` row | Own linked `people` row | No |
| Direct PostgREST `SELECT` on `people` / `rsvps` / `supporter_activities` / `person_accounts` | **Denied (0 rows)** | Staff tables (no `donation_pledge`, no `person_accounts`) | Staff tables (no `donation_pledge`, no `person_accounts`) | Staff tables incl. `donation_pledge` (no `person_accounts`) | All staff tables (no `person_accounts`) | All staff tables (no `person_accounts`) |
| CRM Directory & Breakdown (`GET /api/orgs/[orgSlug]/people`) | `403` | Non-financial | Non-financial (`pledged_donors: null`) | Full incl. `pledged_donors` & filter | Full | Full (read-only) |
| Add/Edit Supporter & Notes (`POST`/`PATCH /people`) | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (active org) | `403` |
| Delete Supporter & Full CSV Export (`DELETE`, `export.csv`) | `403` | `403` | `403` | `403` | Yes (`DELETE` active org; CSV allowed suspended) | `403` |
| Non-Financial Activities (`yard_sign`, `house_party`, `endorsement`, `outreach_touch`, `custom`) | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (active org) | `403` |
| Read/Write `donation_pledge` Activities | Own `supporter_visible` title/date/amount only (never notes) | Hidden / `403` | `403` (`mfa_required` step-up) | Yes (active org for writes) | Yes (active org for writes) | Read-only |
| Toggle `memberships.can_call_time` (`PATCH /members/[membershipId]`) | `403` | `403` | `403` | `403` | Yes (active org) | `403` |

---

## 3. Database Schema & Migration (`supabase/migrations/20261229000001_batch_c1_supporter_crm.sql`)

Verified Stage 1 prerequisites already present in `20261221000001_stage1_schema_and_indexes.sql`:
- `public.people` has `UNIQUE (id, org_id)` and `people_org_email_idx ON public.people (org_id, lower(email))`.
- `public.memberships` has `role text NOT NULL CHECK (role IN ('admin', 'organizer'))` (left **unchanged**!).
- PostgreSQL 15+ column-scoped `ON DELETE SET NULL (col)` is already verified in production migrations (`notification_log`).

### 3.1 `public.memberships` Addition (Staff-Only Preserved)
- Add `can_call_time boolean NOT NULL DEFAULT false`.
- Add `CONSTRAINT memberships_call_time_role_check CHECK (NOT can_call_time OR role = 'organizer')`.
- *(No changes to `memberships.role` constraint or existing `memberships` policies. If an existing member update RPC ever promotes an `organizer` to `admin`, it must clear `can_call_time = false` in the same `UPDATE`.)*

### 3.2 `public.people` Additions
- Add `notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000)`.
- Add `updated_at timestamptz NOT NULL DEFAULT now()`.
- Add trigger `trg_people_updated_at BEFORE UPDATE ON public.people FOR EACH ROW EXECUTE FUNCTION private.touch_updated_at();` *(Never use `people.updated_at` as an engagement signal.)*
- Add index: `CREATE INDEX rsvps_org_person_idx ON public.rsvps (org_id, person_id);` (for fast CTE aggregation in summary and directory RPCs).

### 3.3 New Table: `public.person_accounts` (Server-Only)
```sql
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
```
- **Zero** `anon` or `authenticated` policies or grants. Deleting a `people` row cleanly cascades and removes the `person_accounts` link.

### 3.4 New Table: `public.supporter_activities`
```sql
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
```

### 3.5 Final RLS & Table-Grant Matrix
- **`private.can_access_org_financials(p_org_id uuid)`** (`STABLE SECURITY DEFINER`, `GRANT EXECUTE TO authenticated, service_role`):
  - Returns `true` if `private.is_platform_admin()` (already requires `aal2`)
  - OR `private.user_org_role(p_org_id) = 'admin'` (already requires `aal2`)
  - OR `EXISTS (SELECT 1 FROM public.memberships m WHERE m.org_id = p_org_id AND m.user_id = auth.uid() AND m.role = 'organizer' AND m.can_call_time = true) AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'`.
- **Policy on `public.supporter_activities` (Staff `SELECT` Only — Zero Supporter Access):**
  ```sql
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
  ```
- **Existing tables (`orgs`, `people`, `rsvps`, `memberships`, `events`, `shifts`, `public_orgs`, `public_events`, `public_shifts`):** Unchanged! Supporters have **zero** direct PostgREST access to any private table.
- **Internal SQL Helper (`private.actor_can_access_org_financials(p_org_id uuid, p_actor_user_id uuid, p_actor_aal text)`):** Used inside `service_role`-only RPCs so every RPC verifies membership, role, `can_call_time`, and `p_actor_aal = 'aal2'` directly in SQL without trusting route booleans.

---

## 4. Shared Engagement, Lapsed & Breakdown Definitions

All three read surfaces (`get_org_supporter_summary`, `list_org_supporters`, `get_supporter_profile`) share **one exact org-local date formula** (using `v_today := (now() AT TIME ZONE v_org_tz)::date`):

- **Engagement signals (non-financial only — `donation_pledge` is ALWAYS excluded so hidden pledges never leak via dates or lapsed status):**
  1. `has_upcoming_confirmed_rsvp`: `EXISTS` an `rsvps` row for `(org_id, person_id)` joined to `shifts` where `rsvps.status = 'confirmed'` and `shifts.status = 'active'` and `(shifts.starts_at AT TIME ZONE v_org_tz)::date >= v_today`.
  2. `max_rsvp_engaged_on`: `MAX((shifts.starts_at AT TIME ZONE v_org_tz)::date)` across `rsvps` where `status = 'attended'` OR (`status = 'confirmed'` AND `(shifts.starts_at AT TIME ZONE v_org_tz)::date <= v_today`). *(Cancelled and `no_show` RSVPs do not count as engagement.)*
  3. `max_activity_engaged_on`: `MAX(occurred_on)` across `supporter_activities` where `status = 'completed'` AND `activity_type <> 'donation_pledge'` AND `occurred_on <= v_today`.
  4. `last_contacted_on`: `MAX(occurred_on)` across `supporter_activities` where `activity_type = 'outreach_touch'` AND `status = 'completed'` AND `occurred_on <= v_today`. *(Derived — never drifts on edit/delete.)*
  5. `last_engaged_on`: `GREATEST((people.created_at AT TIME ZONE v_org_tz)::date, COALESCE(max_rsvp_engaged_on, '1900-01-01'::date), COALESCE(max_activity_engaged_on, '1900-01-01'::date))`.
  6. `is_lapsed`: `(NOT has_upcoming_confirmed_rsvp) AND (last_engaged_on < v_today - p_lapsed_days)`.
  7. **Opted-out supporters (`reminders_opt_out = true`):** Remain included in `lapsed_count` and the `lapsed` filter, rendered with a clear `"No reminder emails"` badge (email opt-out is not a do-not-contact flag).

- **Distinct-Person Breakdown Definitions (`get_org_supporter_summary`):**
  - `total_supporters`: `COUNT(DISTINCT people.id)` in org.
  - `volunteers`: distinct people with `>= 1` RSVP in `('confirmed', 'attended')`.
  - `attended_volunteers`: distinct people with `>= 1` RSVP in `('attended')`.
  - `yard_sign_hosts`: distinct people with `>= 1` `yard_sign` activity in `('planned', 'completed')`.
  - `house_party_hosts`: distinct people with `>= 1` `house_party` activity in `('planned', 'completed')`.
  - `endorsements`: distinct people with `>= 1` `endorsement` activity in `('completed')`.
  - `pledged_donors`: distinct people with `>= 1` `donation_pledge` activity in `('planned', 'completed')` — **`NULL`** if SQL actor check fails `actor_can_access_org_financials`.
  - `portal_activated`: distinct people with a `person_accounts` row in org.
  - `lapsed_count`: distinct people where `is_lapsed = true`.

---

## 5. Server-Only RPC Authorization & Invariant Matrix (`service_role` only)

All 9 RPCs revoke `PUBLIC, anon, authenticated` and grant `EXECUTE` strictly to `service_role`:

| RPC | Actor & SQL Invariants | Audit Log |
| :--- | :--- | :--- |
| `create_supporter_person(p_org_id, p_actor_user_id, p_actor_aal, ...)` | Org active; actor is `organizer` or `admin (aal2)` in `p_org_id`; maps `(org_id, lower(email))` unique violation cleanly (`23505` → `409`). | `supporter.created` |
| `update_supporter_person(p_org_id, p_actor_user_id, p_actor_aal, p_person_id, ...)` | Org active; actor is `organizer` or `admin (aal2)`; `p_person_id` belongs to `p_org_id`. | `supporter.updated` |
| `create_supporter_activity(p_org_id, p_actor_user_id, p_actor_aal, p_person_id, p_activity_type, p_status, p_occurred_on, ...)` | Org active; `p_person_id` belongs to `p_org_id`; if `p_activity_type = 'donation_pledge'` requires `actor_can_access_org_financials`, else `organizer` or `admin (aal2)`; if `status = 'completed'` rejects `p_occurred_on > org_today`; populates `created_by_person_id` if actor has a `person_accounts` row. | `supporter_activity.created` |
| `update_supporter_activity(p_org_id, p_actor_user_id, p_actor_aal, p_activity_id, p_person_id, ...)` | Org active; loads stored row by `(id, org_id, person_id)` first; checks financial auth against **both** stored `activity_type` and any requested change (`activity_type` immutable on update to prevent type-swap bypass); forbids `completed` with future `occurred_on`. | `supporter_activity.updated` |
| `delete_supporter_activity(p_org_id, p_actor_user_id, p_actor_aal, p_activity_id, p_person_id)` | Org active; loads stored row by `(id, org_id, person_id)` first; if stored `activity_type = 'donation_pledge'` requires `actor_can_access_org_financials`, else `organizer` or `admin (aal2)`. | `supporter_activity.deleted` |
| `update_member_capabilities(p_org_id, p_actor_user_id, p_actor_aal, p_membership_id, p_can_call_time)` | Org active; actor is `admin (aal2)` in `p_org_id`; target membership belongs to `p_org_id` and has `role = 'organizer'` (`422` otherwise). | `member.capabilities_updated` |
| `link_verified_person_accounts(p_user_id, p_verified_email)` | Called **only** from `POST /auth/confirm` after `verifyOtp` succeeds; finds all active-org `people` rows matching `lower(p_verified_email)`; inserts into `person_accounts` idempotently (`ON CONFLICT (org_id, user_id) DO NOTHING`); if `(org_id, person_id)` is already bound to a *different* `user_id`, logs conflict to `audit_log` (`person_account.link_conflict`) and skips without overwriting. | `person_account.linked` / `person_account.link_conflict` |
| `get_org_supporter_summary(p_org_id, p_actor_user_id, p_actor_aal, p_lapsed_days)` | Actor is `organizer`, `admin (aal2)`, or `platform_admin (aal2)`; clamps `p_lapsed_days` (`7..365`); derives `can_financial` in SQL (`pledged_donors = NULL` otherwise); single-pass CTE aggregation. | None (read) |
| `list_org_supporters(p_org_id, p_actor_user_id, p_actor_aal, p_search, p_type, p_lapsed_days, p_page, p_page_size)` | Same actor checks; rejects `p_type = 'donation_pledge'` with `42501` if not financially authorized; single-pass CTEs with distinct person rows + `COUNT(*) OVER()`, `p_page_size` clamped `1..100`. | None (read) |

---

## 6. Revised Passwordless Supporter Activation Sequence

1. **Zero-Friction Public RSVP Preserved:** `/[orgSlug]/events/[eventId]` never requires login and never creates `auth.users` rows.
2. **Request Link (`POST /api/orgs/[orgSlug]/supporter-access`):**
   - `Cache-Control: no-store`.
   - Validates Turnstile token via `src/lib/turnstile.ts` and enforces atomic rate limits (`rate_limits`: per-IP and per `(org_id, sha256(email))`).
   - Always responds `200 { ok: true, message: "If a supporter record exists for that email, a sign-in link has been sent." }` (zero enumeration).
   - Performs lookup and `signInWithOtp` (using `after()` when available or guarded try/catch with dummy work on miss): only when `org.status === 'active'` and a `people` row exists for `(org_id, lower(email))`, calls `anon.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: "${APP_BASE_URL}/auth/confirm?next=/app/${org.slug}/me" } })`.
   - **Zero** `admin.createUser({ email_confirm: true })` and **zero** `person_accounts` writes at request time.
3. **Verify & Link (`POST /auth/confirm` in `src/app/auth/confirm/route.ts`):**
   - Reuses the existing scanner-safe `GET` confirmation page + `POST` `verifyOtp` flow (and existing `sanitizeNextPath` open-redirect guard).
   - Immediately after `verifyOtp` succeeds, retrieves the verified session's `user.id` and confirmed `user.email`, calls `admin.rpc("link_verified_person_accounts", { p_user_id: user.id, p_verified_email: user.email })`, and then calls `resolveAuthState(supabase)` + `postLoginDestination(authState, nextRaw)`.
   - Works identically for supporters **and** staff (`admin`/`organizer`) signing in via `/login`, automatically linking staff to their matching `people` rows on sign-in.

---

## 7. API Surface & UI Surfaces

### 7.1 API Routes (All under `/api/orgs/[orgSlug]/...`, `Cache-Control: no-store`, malformed JSON `400`, Zod `422`)
- `GET /api/orgs/[orgSlug]/people` — calls `get_org_supporter_summary` + `list_org_supporters` (returns `{ summary, people, pagination }`).
- `POST /api/orgs/[orgSlug]/people` — `organizer` or `admin (aal2)`, active org; pre-generates `personId` + versioned HMAC `unsubscribe_token_hash`; calls `create_supporter_person` (`201` / `409`).
- `GET /api/orgs/[orgSlug]/people/[personId]` — `organizer`, `admin (aal2)`, `platform_admin (aal2)`; returns profile, shared engagement/lapsed fields, and **bounded** recent RSVPs (`LIMIT 50`) + `supporter_activities` (`LIMIT 50`, offset-paginated, excluding `donation_pledge` unless financially authorized).
- `PATCH /api/orgs/[orgSlug]/people/[personId]` — `organizer` or `admin (aal2)`, active org; updates name/phone/notes via `update_supporter_person`.
- `DELETE /api/orgs/[orgSlug]/people/[personId]` — existing `admin (aal2)` active-org route (unchanged; cascades `person_accounts` and `supporter_activities`).
- `POST /api/orgs/[orgSlug]/people/[personId]/activities` — `organizer` or `admin (aal2)` (or `organizer + can_call_time + aal2` for `donation_pledge`), active org.
- `PATCH` & `DELETE /api/orgs/[orgSlug]/people/[personId]/activities/[activityId]` — same rules, verifying stored type inside RPC.
- `PATCH /api/orgs/[orgSlug]/members/[membershipId]` — `admin (aal2)`, active org; calls `update_member_capabilities`.
- `GET /api/orgs/[orgSlug]/me` — authenticated user with a `person_accounts` row for `org.id` (`403` if neither staff nor linked supporter; `{ linked: false }` if staff without a `people` row); returns strictly allowlisted fields (`first_name`, `last_name`, `email`, `reminders_opt_out` — **never** `notes` or `unsubscribe_token_hash`), bounded RSVPs, `supporter_visible` activities (**never** `notes`), and simple impact counts (`attendedShifts`, `upcomingShifts`, `totalActivities`).
- `POST /api/orgs/[orgSlug]/supporter-access` — public, Turnstile + rate-limited, anti-enumeration OTP trigger.

### 7.2 UI Surfaces
- **Upgraded `/app/[orgSlug]/people` (Supporter CRM Directory):** Open to `admin` and `organizer` in `OrgShellNav`; top summary pills (Total Supporters, breakdown by type, `Lapsed (30d+)` pill), search bar, **`+ Add Supporter`** modal, paginated rows with `"No reminder emails"` badge where applicable; Export CSV & Delete remain `admin`-only.
- **New `/app/[orgSlug]/people/[personId]` (Supporter Profile & Timeline):** Contact card, engagement pills, `Last Contacted` / `Last Engaged` / `Needs Follow-Up` indicator, **"Mark Contacted Today"** button (creates a completed `outreach_touch`), editable internal notes, **`+ Log Activity`** form (visibility defaulting to `staff_only`; `donation_pledge` visible only to financially authorized `aal2` users, with an inline MFA step-up prompt if `can_call_time` organizer is at `aal1`), and bounded unified timeline with "Load older" pagination.
- **New `/app/[orgSlug]/me` (Supporter "Your Impact" Portal):** Branded with `org.brand_color`; shows personal counts (attended shifts, upcoming shifts, visible activities), upcoming shifts, and link to `/${orgSlug}` public events. `OrgShellNav` for supporters displays only `Your Impact`, `Events`, and `Sign out`.
- **Updated `/app/[orgSlug]/members`:** Adds `Call Time / Donor Access` (`can_call_time`) toggle on `organizer` rows (`admin (aal2)` only).

---

## 8. Staged Antigravity Implementation Plan (5 Stages)

- **Stage C1-1 — Migration, Types & DB/RLS/RPC Tests:**
  - `supabase/migrations/20261229000001_batch_c1_supporter_crm.sql`, regenerate `database.types.ts`, update Stage 7 table/RPC audit counts, add `tests/db/batch-c1-schema-rls.test.ts` (including **direct PostgREST** tests verifying `anon` and `supporter` sessions get 0 rows and cannot read `people.notes`, `unsubscribe_token_hash`, `person_accounts`, or `supporter_activities`, and cannot write any new table; `organizer` vs `organizer + can_call_time (aal1 vs aal2)` vs `admin (aal2)` financial isolation; pledge exclusion from lapsed/engagement dates; `ON DELETE CASCADE` on `person_accounts`).
- **Stage C1-2 — Auth Guards, Validation & Verified Supporter Activation:**
  - Update `src/lib/auth/guards.ts` (`canCallTime`, `personAccounts`, `requireOrgFinancialAccess`, `postLoginDestination` routing supporter-only users to `/app/[orgSlug]/me`), add `src/lib/validation/supporters.ts`, add `POST /api/orgs/[orgSlug]/supporter-access` (Turnstile + rate limits), wire `link_verified_person_accounts` into `POST /auth/confirm`, and unit + integration tests (request creates zero link; verified OTP creates link once; conflict fails closed without overwriting; staff sign-in links without role downgrade).
- **Stage C1-3 — Supporter CRM, Activity, Member Capability & `/me` API Routes:**
  - Upgrade `GET` + add `POST /api/orgs/[orgSlug]/people`, add `/people/[personId]`, `/activities`, `/activities/[activityId]`, `PATCH /members/[membershipId]`, and `GET /api/orgs/[orgSlug]/me` + full RBAC/MFA/cross-org/financial-isolation integration tests.
- **Stage C1-4 — Supporter CRM, Profile, Self-Portal & Team UI:**
  - Upgrade `/app/[orgSlug]/people` + `org-shell-nav.tsx`, add `/app/[orgSlug]/people/[personId]`, add `/app/[orgSlug]/me`, add `can_call_time` toggle in `/app/[orgSlug]/members`, verify `typecheck`, `lint`, and `next build`.
- **Stage C1-5 — Final Batch C1 Acceptance & Full Regression Gate:**
  - End-to-end acceptance tests (`public_*` views unchanged, zero-friction RSVP preserved, `/me` never exposes `notes` or `unsubscribe_token_hash`, concurrent duplicate email creation returns `409`, org-local timezone boundaries), `supabase db reset --local && npm run db:types:check`, `typecheck`, `lint`, `build`, and full Vitest suite.
