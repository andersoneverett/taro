# AllPolitics Batch A Build Specification — Win Plan, Field Log & Dashboard Pacing

**Version:** 1.4 (Frozen Implementation Spec — Final Council Amendments Incorporated)  
**Status:** Frozen & Ready for Stage A1 Implementation  
**Scope:** Strictly additive migration on top of **AllPolitics V0.1** (`main` at `f6e7fe5` + `vercel.json` `crons` fix + public RSVP `managePath` leak fix verified 6/6)  
**Legacy Reference:** Retires Taro Master Sheet `Dashboard`, `Win Plan`, and `Field Log` (plus Extension `Launch` & `Field Log` tabs) into Postgres as the single system of record.

---

## Changelog (v1.3 → v1.4 — Final Freeze)

- **`platform_admin` (`aal2`) Win Plan access unified everywhere (C2):** Added `platform_admin (aal1)` / `platform_admin (aal2)` to the permissions matrix, updated `PUT /api/orgs/[orgSlug]/win-plan` and `upsert_win_plan_settings` to accept actors verified in `public.platform_admins` (without requiring a `memberships` row) as well as org `admin`s, recorded `actor_role` in `audit_log.metadata`, and added `aal1`/`aal2` tests.
- **RLS AAL2 contract made explicit (C1):** Documented the verified V0.1 helper behavior (`private.is_platform_admin()` and `private.user_org_role(org_id)` both require `auth.jwt() ->> 'aal' = 'aal2'` for `platform_admin` and org `admin`, while allowing `organizer` at `aal1`) and added direct DB RLS tests for all 4 role/AAL combinations.
- **SQL-side trust boundaries pinned (H2, H3):**
  - `get_win_plan_aggregates` now takes `p_actor_user_id` instead of a caller-supplied boolean and decides captain-name visibility in SQL.
  - All RPCs derive `v_today := (now() AT TIME ZONE o.timezone)::date` internally from `public.orgs.timezone` (never accepting a client- or route-supplied date).
  - `calibration_totals` explicitly filters `activity_date >= p_campaign_start_date` when set.
- **Operational definitions refined (C3, C4, H1):**
  - `captain_candidates` counts `COUNT(DISTINCT r.shift_id) >= 2` (explicitly all-time across cycles).
  - `underfilled_shifts` counts `rsvps.status IN ('confirmed', 'attended')` (excluding `'no_show'`).
  - Rolling attendance pace excludes `activity_type = 'other'` (while `'other'` contacts/IDs still count in totals and contact pace).
  - On Election Day (`daysRemaining === 0`), `requiredContactsPerWeek` and `requiredAttendancesPerWeek` return `null` so UI shows remaining goal + Election Day status instead of a misleading 1-week target.
  - Calibration source is now reported **per rate** (`"live" | "plan" | "plan_zero_fallback"`).
- **API & UI ergonomics tightened:**
  - `POST /field-log` route does not reject suspended orgs before the RPC runs (allowing `200` matching replay); `409 Conflict` returns `existing_entry` so the UI keeps user edits and offers **"Update saved entry"** (`PATCH`) or **"Save as new entry"**.
  - `GET /field-log` joins `events.title` and `shifts.starts_at` server-side; `GET /field-log/export.csv` honors active filters, accumulates all pages (500/page) into `serializeCsv`, writes `audit_log`, then returns the CSV.
  - Invalid/cross-org `eventId`/`shiftId` FK errors map to `422`; Zod caps counts at `1_000_000`; duplicate `§5.8` renumbered to `§5.8` / `§5.9`.
  - Check-in bridge added to Stage A4 and Section 10 tests, with org-validated prefill, shift start date in `orgs.timezone`, editable prefill labeling, and an existing-entry warning to prevent accidental double-logging.
  - Added org-deletion cascade test with linked `field_log` rows.

---

## 1. Goals & Non-Goals

### Goals
1. **Migrate `Win Plan` into Postgres (`win_plan_settings`)** as a **Goal & Pace Tracker** so every organization (or an onboarding `platform_admin`) can configure election math, turnout/win-threshold assumptions, benchmarks, and an optional `campaign_start_date`.
2. **Migrate `Field Log` into Postgres (`field_log`)** with idempotent submissions (payload-matched `200` replay / `409` conflict returning `existing_entry`), strict numeric invariants (`contacts <= attempts`, `support_ids <= contacts`), optional linkage to existing `events`/`shifts`, a check-in → Field Log bridge, and paginated org-scoped CSV export.
3. **Implement a pure, unit-tested calculation engine (`src/lib/win-plan.ts`)** with floating-point guards, per-rate calibration sources, zero-rate fallback warnings, exact 14-day rolling pace, exact final-week / Election Day handling, Pace Health status, and monotonic Low/Base/High turnout sensitivity scenarios.
4. **Upgrade the Org Overview (`/app/[orgSlug]`)** with live pacing KPIs (or `"Set up your Win Plan"` when unconfigured) and a "Needs Attention" panel covering `underfilled_shifts` (published events, next 72h, `< 50%` filled) and `captain_candidates` (`>= 2` distinct attended shifts).
5. **Preserve 100% of V0.1 security invariants** — zero client-side writes, `SELECT`-only RLS for `authenticated`, `aal2` MFA enforcement for `admin` and `platform_admin` in both routes and RLS, suspended-org read-only enforcement (with safe idempotency replay and admin CSV export), composite `org_id` foreign keys, SQL-enforced actor/ownership checks, formula-neutralized CSV downloads, and `audit_log` coverage.

### Non-Goals & Confirmed Subsequent Batches (`A → D → B → C`)
- **Batch D (Required — next after A):** Editable per-org email templates (`Templates` tab), `post_shift_thanks` (`attended`), `missed_shift_reengage` (`no_show`), and weekly coordinator digest.
- **Batch B:** Outbound calling (`scripts`, `call_sessions`, `call_results`, multi-caller queue leases, mobile Call Page). Native `call_results` will `UNION ALL` with `field_log` inside `get_win_plan_aggregates` so callers never double-enter activity.
- **Batch C:** Field experiments (`experiments`, `assignments`, hash-based cluster assignment, single-blind routing across both Batch D email templates and Batch B call scripts, pseudonymized research CSV snapshots for local R + Ollama).
- **`stale_new_leads` alert:** Legacy Taro checked `Volunteers.Status = 'New'` older than 48h. AllPolitics V0.1 `people` has no lead-status column; deferred.
- **CSV Import UI:** One-time migration from the archived Taro Sheet can run via a small CLI seed script later; Batch A ships manual entry + CSV export.
- **Chrome Extension changes:** No extension API contract work in Batch A.

---

## 2. Existing V0.1 Baseline (Verified)

- **Repo:** `/Users/everettanderson/development/AllPolitics/` (`main` at `f6e7fe5` + verified `vercel.json` `crons` fix & public RSVP `managePath` leak fix)
- **Existing `public` tables (16):** `orgs`, `org_private_settings`, `platform_admins`, `memberships`, `events`, `event_private_details`, `shifts`, `people`, `email_suppressions`, `rsvps`, `event_manage_tokens`, `email_outbox`, `reminder_sends`, `notification_log`, `rate_limits`, `audit_log`
- **Existing `public` views (3):** `public_orgs`, `public_events`, `public_shifts`
- **Existing composite unique keys reused:** `events(id, org_id)`, `shifts(id, event_id, org_id)`
- **Existing `private` helpers reused (verified in `20261221000003_stage1_views_rls_grants.sql`):**
  - `private.is_platform_admin()` — returns `true` iff `auth.uid() IS NOT NULL AND auth.jwt() ->> 'aal' = 'aal2' AND EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = auth.uid())`
  - `private.user_org_role(p_org_id uuid)` — returns `'admin'` only when `m.role = 'admin' AND auth.jwt() ->> 'aal' = 'aal2'`; returns `'organizer'` when `m.role = 'organizer'`; returns `NULL` for an `aal1` admin
  - `private.touch_updated_at()`
- **Existing shared libraries reused:** `src/lib/csv.ts`, `src/lib/auth/guards.ts`, `src/lib/ui/format.ts`
- **Existing export route convention:** `/api/orgs/[orgSlug]/people/export.csv`, `/api/orgs/[orgSlug]/events/[eventId]/export.csv`
- **Existing nav shell:** `src/components/org-shell-nav.tsx` (`Overview`, `Events`, plus admin-only `People`, `Settings`, `Team`)

> **One narrow touch on an existing table:** Adding a `BEFORE DELETE` trigger (`trg_events_clear_field_log_links`) on `public.events` so deleting an event clears both `field_log.event_id` and `field_log.shift_id` cleanly before FK actions run. No existing columns, views, or RPCs are altered.

---

## 3. Database Schema (Strictly Additive Migration)

**Migration file:** `supabase/migrations/20261227000001_batch_a_win_plan_and_field_log.sql`  
*(Numbered `20261227000001` to sort strictly after `20261226000001_stage6_checkin_walkin_rpc.sql`.)*

### 3.1 `public.win_plan_settings`

One configuration row per organization (never created by `GET`; created only on explicit `PUT` save by an org `admin` at `aal2` or `platform_admin` at `aal2`).

```sql
CREATE TABLE public.win_plan_settings (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  election_date date NOT NULL,
  campaign_start_date date,
  registered_voters integer NOT NULL DEFAULT 50000 CHECK (registered_voters > 0),
  expected_turnout_pct numeric(5,4) NOT NULL DEFAULT 0.3000
    CHECK (expected_turnout_pct > 0 AND expected_turnout_pct <= 1),
  win_threshold_pct numeric(5,4) NOT NULL DEFAULT 0.5200
    CHECK (win_threshold_pct > 0 AND win_threshold_pct <= 1),
  baseline_support_pct numeric(5,4) NOT NULL DEFAULT 0.4200
    CHECK (baseline_support_pct >= 0 AND baseline_support_pct <= 1),
  target_contact_rate numeric(5,4) NOT NULL DEFAULT 0.2200
    CHECK (target_contact_rate > 0 AND target_contact_rate <= 1),
  target_support_id_rate numeric(5,4) NOT NULL DEFAULT 0.3500
    CHECK (target_support_id_rate > 0 AND target_support_id_rate <= 1),
  target_contacts_per_shift numeric(7,2) NOT NULL DEFAULT 20.00
    CHECK (target_contacts_per_shift > 0),
  support_id_buffer numeric(5,3) NOT NULL DEFAULT 1.150
    CHECK (support_id_buffer >= 1.000 AND support_id_buffer <= 3.000),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT win_plan_campaign_start_lte_election
    CHECK (campaign_start_date IS NULL OR campaign_start_date <= election_date)
);

CREATE TRIGGER trg_win_plan_settings_updated_at
  BEFORE UPDATE ON public.win_plan_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();
```

### 3.2 `public.field_log`

Idempotency-keyed daily outreach log entries per organization.

```sql
CREATE TABLE public.field_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  logged_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  event_id uuid,
  shift_id uuid,
  activity_date date NOT NULL,
  activity_type text NOT NULL CHECK (
    activity_type IN ('canvass', 'phonebank', 'textbank', 'other')
  ),
  volunteers_attended integer NOT NULL DEFAULT 0 CHECK (volunteers_attended >= 0),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  contacts integer NOT NULL DEFAULT 0 CHECK (contacts >= 0),
  support_ids integer NOT NULL DEFAULT 0 CHECK (support_ids >= 0),
  notes text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_log_contacts_lte_attempts CHECK (contacts <= attempts),
  CONSTRAINT field_log_support_lte_contacts CHECK (support_ids <= contacts),
  CONSTRAINT field_log_shift_requires_event CHECK (shift_id IS NULL OR event_id IS NOT NULL),
  FOREIGN KEY (event_id, org_id)
    REFERENCES public.events(id, org_id) ON DELETE SET NULL (event_id),
  FOREIGN KEY (shift_id, event_id, org_id)
    REFERENCES public.shifts(id, event_id, org_id) ON DELETE SET NULL (shift_id),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX field_log_org_date_idx
  ON public.field_log (org_id, activity_date DESC, created_at DESC, id DESC);

CREATE INDEX field_log_org_event_idx
  ON public.field_log (org_id, event_id)
  WHERE event_id IS NOT NULL;

CREATE INDEX field_log_shift_event_org_idx
  ON public.field_log (shift_id, event_id, org_id)
  WHERE shift_id IS NOT NULL;

CREATE TRIGGER trg_field_log_updated_at
  BEFORE UPDATE ON public.field_log
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();
```

### 3.3 Event Deletion Trigger (Preserves `field_log` Linkage Invariant)

```sql
CREATE OR REPLACE FUNCTION private.clear_field_log_links_on_event_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  UPDATE public.field_log
  SET event_id = NULL,
      shift_id = NULL
  WHERE org_id = OLD.org_id
    AND event_id = OLD.id;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION private.clear_field_log_links_on_event_delete()
  FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_events_clear_field_log_links
  BEFORE DELETE ON public.events
  FOR EACH ROW
  EXECUTE FUNCTION private.clear_field_log_links_on_event_delete();
```

---

## 4. Security, RLS, Grants & RPC Matrix

### 4.1 RLS & Grants (AAL2 Enforced in SQL via Verified V0.1 Helpers)

Both `private.is_platform_admin()` and `private.user_org_role(org_id)` check `coalesce(auth.jwt() ->> 'aal', '') = 'aal2'` for `platform_admin` and org `admin`, returning `false`/`NULL` at `aal1`, while permitting `organizer` at `aal1`.

```sql
ALTER TABLE public.win_plan_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.field_log ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.win_plan_settings, public.field_log FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.win_plan_settings, public.field_log TO service_role;
GRANT SELECT ON public.win_plan_settings, public.field_log TO authenticated;

CREATE POLICY win_plan_settings_select_authenticated
  ON public.win_plan_settings
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );

CREATE POLICY field_log_select_authenticated
  ON public.field_log
  FOR SELECT
  TO authenticated
  USING (
    private.is_platform_admin()
    OR private.user_org_role(org_id) IN ('admin', 'organizer')
  );
```

### 4.2 Role & Suspended-Org Permissions Matrix

| Operation | `anon` | `organizer` | `admin` (`aal1`) | `admin` (`aal2`) | `platform_admin` (`aal1`) | `platform_admin` (`aal2`) | Suspended Org |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Read `win_plan_settings` / `field_log` | ❌ | ✅ | ❌ (RLS + route) | ✅ | ❌ (RLS + route) | ✅ | ✅ (read-only) |
| Edit `win_plan_settings` | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ *(onboarding)* | ❌ (`403`) |
| Create `field_log` entry | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ *(unless member)* | ❌ (`403`) |
| Replay `field_log` (same key & payload) | ❌ | ✅ | ❌ | ✅ | ❌ | ❌ *(unless member)* | ✅ (`200 duplicate`) |
| Replay `field_log` (same key, diff payload) | ❌ | `409` | ❌ | `409` | ❌ | ❌ *(unless member)* | `409` |
| Edit `field_log` entry | ❌ | ✅ (own) / ❌ (others) | ❌ | ✅ (any) | ❌ | ❌ *(unless member)* | ❌ (`403`) |
| Delete `field_log` entry | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ *(unless member)* | ❌ (`403`) |
| View `captain_candidates` | ❌ | Count only | ❌ | Names + counts | ❌ | Names + counts | ✅ (read-only) |
| Export `field_log` CSV | ❌ | ❌ | ❌ | ✅ | ❌ | ❌ *(unless member)* | ✅ (allowed) |

*(Note: `platform_admin` onboarding support applies specifically to viewing/configuring `win_plan_settings` and viewing overview/captain names without needing an org `memberships` row; day-to-day `field_log` writes remain org-member operations.)*

### 4.3 `SECURITY DEFINER` RPCs (Service-Role Executed)

Every RPC has `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE TO service_role`.

> **Trust boundary rule:** Routes authenticate the session, resolve `org.id` from `orgSlug`, and enforce `aal2` for `admin` and `platform_admin`. SQL RPCs **never** accept client-supplied dates or privilege flags: they derive `v_today := (now() AT TIME ZONE o.timezone)::date` internally and independently verify `memberships` / `platform_admins`, org status, and entry ownership.

1. **`public.get_win_plan_aggregates(p_org_id uuid, p_actor_user_id uuid)`**
   - Loads `o.timezone` from `public.orgs` and computes `v_today := (now() AT TIME ZONE o.timezone)::date`.
   - Loads `v_campaign_start := w.campaign_start_date` from `public.win_plan_settings` (`NULL` if unsaved).
   - Determines `v_can_see_captain_names` **in SQL**: `true` iff `p_actor_user_id` is in `public.platform_admins` OR has `memberships.role = 'admin'` for `p_org_id`.
   - Computes **entirely in SQL** (no 1,000-row PostgREST truncation):
     - `today_date`: `v_today` (`YYYY-MM-DD`).
     - `totals`: `COALESCE(SUM(...), 0)` for `volunteers_attended`, `attempts`, `contacts`, `support_ids` where `org_id = p_org_id` and `(v_campaign_start IS NULL OR activity_date >= v_campaign_start)`.
     - `calibration_totals`: same `SUM`s filtered by `org_id = p_org_id`, `(v_campaign_start IS NULL OR activity_date >= v_campaign_start)`, **AND `activity_type <> 'other'`**, plus `contacts_with_volunteers` (`SUM(contacts) FILTER (WHERE volunteers_attended > 0)`) and `volunteers_with_positive` (`SUM(volunteers_attended) FILTER (WHERE volunteers_attended > 0)`).
     - `rolling_14d`: filtered to `activity_date BETWEEN (v_today - 13) AND v_today` (and `>= v_campaign_start` if set):
       - `contacts`, `support_ids`: includes all activity types (including `'other'`).
       - `volunteers_attended_for_pace`: `COALESCE(SUM(volunteers_attended) FILTER (WHERE activity_type <> 'other'), 0)` (excludes `'other'` so non-contact events like house parties do not artificially erase the weekly attendance gap).
     - `underfilled_shifts`: JSON array of active shifts belonging to **`events.status = 'published'`** (both `public` and `unlisted`) where `starts_at >= now() AND starts_at <= now() + interval '72 hours'`, `capacity IS NOT NULL AND capacity > 0`, and `taken_spots::numeric / capacity < 0.5`, where `taken_spots` counts **`rsvps.status IN ('confirmed', 'attended')`** (excluding `'no_show'`). Ordered by `starts_at ASC`.
     - `captain_candidate_count`: integer count of `people` in `p_org_id` with **`COUNT(DISTINCT r.shift_id) >= 2`** where `r.status = 'attended' AND r.shift_id IS NOT NULL` *(intentionally all-time across cycles so veteran volunteers still surface)*.
     - `captain_candidates`: JSON array of `{ person_id, first_name, last_name, attended_shift_count }` ordered by `attended_shift_count DESC` (limit `20`) — returned as `[]` unless `v_can_see_captain_names = true`.
2. **`public.upsert_win_plan_settings(p_org_id uuid, p_actor_user_id uuid, ...settings)`**
   - Verifies actor in SQL: checks if `p_actor_user_id` has `memberships.role = 'admin'` for `p_org_id` (`v_actor_role := 'admin'`) OR exists in `public.platform_admins` (`v_actor_role := 'platform_admin'`). Rejects otherwise (`insufficient_privilege`).
   - Verifies org exists and `status = 'active'`; raises `check_violation` if suspended.
   - Upserts on `org_id` (`updated_by = p_actor_user_id`).
   - Writes `audit_log` (`action = 'win_plan.updated'`, `target_type = 'win_plan_settings'`, `target_id = p_org_id`, `actor_user_id = p_actor_user_id`, `metadata: { actor_role: v_actor_role }`).
3. **`public.create_field_log_entry(p_org_id uuid, p_actor_user_id uuid, ...entry)`**
   - Verifies `memberships` row for `(p_actor_user_id, p_org_id)` has `role IN ('admin', 'organizer')`.
   - Loads `o.status, o.timezone` and derives `v_today := (now() AT TIME ZONE o.timezone)::date`.
   - **Step 1 — Idempotency check FIRST (before suspended-org check):**
     - Looks up existing row by `(org_id, idempotency_key)`.
     - If found: compares normalized fields (`activity_date`, `activity_type`, `volunteers_attended`, `attempts`, `contacts`, `support_ids`, `notes`, `event_id`, `shift_id`).
       - Match → returns `{ status: 'duplicate', entry }`.
       - Mismatch → returns `{ status: 'conflict', entry }` (returning `entry` so the UI can offer a 1-click `PATCH`).
   - **Step 2 — Active-org & date checks (new inserts only):**
     - Verifies `o.status = 'active'`; otherwise raises `check_violation` (`403`).
     - Verifies `p_activity_date <= v_today`; otherwise raises `check_violation` (`422`).
   - **Step 3 — Atomic insert:** `INSERT ... ON CONFLICT (org_id, idempotency_key) DO NOTHING RETURNING *`. (If a concurrent insert raced past Step 1, re-run Step 1 comparison and return `'duplicate'` or `'conflict'`.)
   - Writes `audit_log` only on fresh insert (`action = 'field_log.created'`, `target_type = 'field_log'`, `target_id = entry.id`, `actor_user_id = p_actor_user_id`).
4. **`public.update_field_log_entry(p_org_id uuid, p_id uuid, p_actor_user_id uuid, ...entry)`**
   - Verifies `memberships` row for `(p_actor_user_id, p_org_id)` and derives `v_today := (now() AT TIME ZONE o.timezone)::date`.
   - Verifies `o.status = 'active'`.
   - Fetches target row scoped to `org_id` (`not_found` → `404`).
   - Ownership check in SQL: requires `v_member_role = 'admin'` OR (`v_member_role = 'organizer'` AND `row.logged_by = p_actor_user_id`).
   - Verifies `p_activity_date <= v_today`.
   - Updates editable fields (never `idempotency_key`, `org_id`, or `logged_by`).
   - Writes `audit_log` (`action = 'field_log.updated'`, `target_type = 'field_log'`, `target_id = p_id`, `actor_user_id = p_actor_user_id`).
5. **`public.delete_field_log_entry(p_org_id uuid, p_id uuid, p_actor_user_id uuid)`**
   - Verifies `memberships` row for `(p_actor_user_id, p_org_id)` has `role = 'admin'`.
   - Verifies `o.status = 'active'`.
   - Deletes row scoped to `org_id` (`RETURNING` counts only, no raw notes; `not_found` → `404`).
   - Writes `audit_log` (`action = 'field_log.deleted'`, `target_type = 'field_log'`, `target_id = p_id`, `actor_user_id = p_actor_user_id`, `metadata: { activity_date, activity_type, attempts, contacts, support_ids }`).

---

## 5. Pure Calculation Engine (`src/lib/win-plan.ts`)

Zero database or React imports. Takes `{ settings, totals, calibrationTotals, rolling14d, todayDate }` and returns a deterministic typed `WinPlanSummary`. All date math uses `YYYY-MM-DD` calendar dates evaluated in `orgs.timezone`.

### 5.1 Rounding Guard Helper

```ts
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const ceilSafe = (n: number) => Math.ceil(round6(n));
const roundSafe = (n: number) => Math.round(round6(n));
```

### 5.2 Inputs & Defaults

| Field | Default | Validation |
|---|---|---|
| `electionDate` | `today + 120 days` (`YYYY-MM-DD`) | Valid ISO calendar date |
| `campaignStartDate` | `null` | Optional valid ISO date, `<= electionDate` |
| `registeredVoters` | `50000` | Integer `1..100_000_000` |
| `expectedTurnoutPct` | `0.30` | `0 < x <= 1` |
| `winThresholdPct` | `0.52` | `0 < x <= 1` |
| `baselineSupportPct` | `0.42` | `0 <= x <= 1` |
| `targetContactRate` | `0.22` | `0 < x <= 1` |
| `targetSupportIdRate` | `0.35` | `0 < x <= 1` |
| `targetContactsPerShift` | `20` | `x > 0` |
| `supportIdBuffer` | `1.15` | `1 <= x <= 3` |

### 5.3 Per-Rate Calibration, Exclusions & Zero-Rate Fallbacks

Computed from **`calibrationTotals`** (excludes `activity_type = 'other'` and filters `activity_date >= campaign_start_date` when set). Each rate reports its own `source: "live" | "plan" | "plan_zero_fallback"`:

| Metric | Live Threshold | Live Formula | Zero-Rate Fallback & Warning |
|---|---|---|---|
| `effectiveContactRate` | `cal.attempts >= 50` | `cal.contacts / cal.attempts` | If `=== 0`: fall back to `targetContactRate`, `source = "plan_zero_fallback"`, add `"zero_contact_rate"` to `liveRateWarnings` |
| `effectiveSupportIdRate` | `cal.contacts >= 25` | `cal.supportIds / cal.contacts` | If `=== 0`: fall back to `targetSupportIdRate`, `source = "plan_zero_fallback"`, add `"zero_support_id_rate"` to `liveRateWarnings` |
| `effectiveContactsPerAttendance` | `cal.volunteersWithPositive >= 5` | `cal.contactsWithVolunteers / cal.volunteersWithPositive` | If `=== 0`: fall back to `targetContactsPerShift`, `source = "plan_zero_fallback"`, add `"zero_contacts_per_attendance"` to `liveRateWarnings` |

### 5.4 Core Win-Number & Target Formulas

```ts
expectedBallots = roundSafe(registeredVoters * expectedTurnoutPct);
winNumber = ceilSafe(expectedBallots * winThresholdPct);
estimatedBaseVotes = roundSafe(expectedBallots * baselineSupportPct);
voteGap = Math.max(0, winNumber - estimatedBaseVotes);

requiredSupportIds = ceilSafe(voteGap * supportIdBuffer);
requiredContacts = ceilSafe(requiredSupportIds / effectiveSupportIdRate);
requiredAttempts = ceilSafe(requiredContacts / effectiveContactRate);

daysRemaining = Math.max(0, calendarDaysBetween(todayDate, electionDate)); // 0 if electionDate <= todayDate
exactWeeksRemaining = daysRemaining / 7;
weeksRemainingForTarget = daysRemaining > 0 ? Math.max(1, roundTo(exactWeeksRemaining, 1)) : 0;
```

### 5.5 Rolling 14-Day Pace & Election-Day Handling

Window: **inclusive `[todayDate - 13 days, todayDate]`** (exactly 14 calendar days, divided by `2` weeks).

```ts
rollingContactsPerWeek = roundTo(rolling14d.contacts / 2, 1);
rollingSupportPerWeek = roundTo(rolling14d.supportIds / 2, 1);
rollingAttendancesPerWeek = roundTo(rolling14d.volunteersAttendedForPace / 2, 1);

// At Current Pace uses exact remaining time (0 on Election Day — no phantom week).
atCurrentPaceContacts = roundSafe(totals.contacts + rollingContactsPerWeek * exactWeeksRemaining);
atCurrentPaceSupportIds = roundSafe(totals.supportIds + rollingSupportPerWeek * exactWeeksRemaining);

// On Election Day (daysRemaining === 0), weekly targets are null (no actionable weeks remain).
requiredContactsPerWeek =
  daysRemaining > 0
    ? ceilSafe(Math.max(0, requiredContacts - totals.contacts) / weeksRemainingForTarget)
    : null;
requiredAttendancesPerWeek =
  requiredContactsPerWeek !== null
    ? ceilSafe(requiredContactsPerWeek / effectiveContactsPerAttendance)
    : null;
weeklyAttendanceGap =
  requiredAttendancesPerWeek !== null
    ? Math.max(0, requiredAttendancesPerWeek - rollingAttendancesPerWeek)
    : null;
```

### 5.6 Pace Health Status (Evaluated in Strict Order)

1. `"Election Ended"` if `electionDate < todayDate`
2. `"No Target"` if `requiredContacts === 0`
3. `"Goal Reached"` if `totals.contacts >= requiredContacts`
4. `"Election Day"` if `electionDate === todayDate`
5. `"No Recent Activity"` if `rollingContactsPerWeek === 0`
6. `"On Track"` if `atCurrentPaceContacts >= requiredContacts * 0.95`
7. `"Watch"` if `atCurrentPaceContacts >= requiredContacts * 0.75`
8. `"Behind Pace"` otherwise

### 5.7 Turnout Sensitivity Scenarios

Clamping preserves `lowTurnoutPct <= expectedTurnoutPct <= highTurnoutPct` for every valid `(0, 1]` input:

```ts
const lowTurnoutPct = round6(Math.min(expectedTurnoutPct, Math.max(0.05, expectedTurnoutPct - 0.05)));
const highTurnoutPct = round6(Math.max(expectedTurnoutPct, Math.min(0.95, expectedTurnoutPct + 0.05)));
```

Each row returns: `{ label, turnoutPct, expectedBallots, winNumber, voteGap, requiredContacts }`.

### 5.8 Unit Semantics & Operational Estimate Disclaimer

- **`volunteers_attended`** counts **volunteer attendances** (one person participating in one logged activity), not `events`/`shifts` rows. UI labels use `volunteer attendances/wk` and `contacts / volunteer attendance`.
- **`attempts`, `contacts`, and `support_ids`** are aggregate activity counts, not deduplicated voter-file records. UI displays a concise note that Win Plan outputs are **operational planning estimates** toward user-set goals rather than verified unique-voter totals or election forecasts.

### 5.9 Server Data Loader (`src/lib/win-plan-data.ts`)

Thin wrapper calling `admin.rpc("get_win_plan_aggregates", { p_org_id, p_actor_user_id })` and passing the SQL-aggregated result straight into `computeWinPlanSummary(...)`. Zero JS summing of raw `field_log` rows.

---

## 6. Validation Schemas (`src/lib/validation/win-plan.ts`)

Using `zod`:
- `winPlanSettingsSchema`: validates Section 5.2 (decimal rates `0–1`, `campaignStartDate <= electionDate` when present).
- `fieldLogCreateSchema`:
  - `activityDate`: `YYYY-MM-DD` (rejects invalid calendar dates like `2026-02-30`; RPC enforces `<= v_today` in `orgs.timezone`).
  - `activityType`: `'canvass' | 'phonebank' | 'textbank' | 'other'`.
  - `volunteersAttended`, `attempts`, `contacts`, `supportIds`: finite integers `0..1_000_000`.
  - `.refine(d => d.contacts <= d.attempts, "Contacts cannot exceed attempts.")`
  - `.refine(d => d.supportIds <= d.contacts, "Support IDs cannot exceed contacts.")`
  - `notes`: string, trimmed, max `2000` chars.
  - `eventId`: optional UUID nullable; `shiftId`: optional UUID nullable (refine: `shiftId` requires `eventId`).
  - `idempotencyKey`: string, 1–128 chars (client generates `crypto.randomUUID()` per form open).
- `fieldLogUpdateSchema`: same editable fields except `idempotencyKey`.
- `fieldLogListQuerySchema`: `limit` integer `1..200` (default `50`), `offset` integer `>= 0` (default `0`), optional `from`, `to` (`from <= to`), `activityType`, `eventId`.

---

## 7. API Routes

All routes live under `/api/orgs/[orgSlug]/...`, return `{ error }` JSON with proper status codes (`401`, `403`, `404`, `409`, `422`), map FK violation `23503` (invalid/cross-org `eventId`/`shiftId`) to `422`, and set `Cache-Control: no-store`.

| Method | Path | Auth | Behavior |
|---|---|---|---|
| `GET` | `/api/orgs/[orgSlug]/win-plan` | `organizer`, `admin` (`aal2`), or `platform_admin` (`aal2`) | Returns `{ settings, isDefault, summary, scenarios, totals, calibrationTotals, rolling14d }`. Never creates a row. |
| `PUT` | `/api/orgs/[orgSlug]/win-plan` | `admin` (`aal2`) or `platform_admin` (`aal2`), active org | Validates with `winPlanSettingsSchema`, calls `upsert_win_plan_settings` RPC, returns updated summary. |
| `GET` | `/api/orgs/[orgSlug]/field-log` | `organizer`, `admin` (`aal2`), or `platform_admin` (`aal2`) | Paginated list (`limit` default `50`, max `200`; `offset >= 0`), deterministic order `activity_date DESC, created_at DESC, id DESC`, joining `events(title)` and `shifts(starts_at)` server-side. |
| `POST` | `/api/orgs/[orgSlug]/field-log` | `organizer` or `admin` (`aal2`) | **Does not** pre-reject suspended orgs before calling `create_field_log_entry` RPC. Returns `201` on insert, `200 { duplicate: true, entry }` on matching replay (including suspended org), `409 { error, code: "idempotency_conflict", existing_entry }` on differing payload replay, `403` on new insert into suspended org, `422` on future date or invalid event/shift FK. |
| `PATCH` | `/api/orgs/[orgSlug]/field-log/[id]` | `admin` (`aal2`) or entry creator (`organizer`), active org | Validates with `fieldLogUpdateSchema`, calls `update_field_log_entry` RPC (membership + ownership enforced in SQL). |
| `DELETE` | `/api/orgs/[orgSlug]/field-log/[id]` | `admin` (`aal2`), active org | Calls `delete_field_log_entry` RPC. |
| `GET` | `/api/orgs/[orgSlug]/field-log/export.csv` | `admin` (`aal2`) *(allowed if suspended)* | Honors active query filters (`from`, `to`, `activityType`, `eventId`). Accumulates all matching rows server-side in 500-row pages (ordered deterministically by `activity_date DESC, created_at DESC, id DESC`), writes `audit_log` (`action = 'field_log.exported'`, `metadata: { row_count, filters }`), then builds and returns the formula-neutralized UTF-8 CSV via `serializeCsv` + `buildCsvDownloadHeaders`. |

### CSV Export Columns (`field-log-{orgSlug}-{YYYY-MM-DD}.csv`)
`id`, `activity_date`, `activity_type`, `volunteers_attended`, `attempts`, `contacts`, `support_ids`, `event_title`, `shift_starts_at`, `notes`, `created_at`

---

## 8. UI Routes & Navigation

### 8.1 `src/components/org-shell-nav.tsx`
Add `Win Plan` (`/app/[orgSlug]/win-plan`) and `Field Log` (`/app/[orgSlug]/field-log`) visible to both `admin` and `organizer`.

### 8.2 `/app/[orgSlug]` — Overview Upgrade
- Keep existing 3 KPI cards (`Published Events`, `Upcoming Active Shifts`, `Active RSVPs`).
- **Pacing Snapshot strip:**
  - When unsaved (`isDefault === true`): render **"Set up your Win Plan"** prompt card (CTA for `admin`/`platform_admin`; read-only hint for `organizer`) rather than placeholder-voter math.
  - When saved: render Pace Health badge, Contacts Progress bar, Weekly Attendance Pace (`rollingAttendancesPerWeek / requiredAttendancesPerWeek`, or remaining contacts on Election Day), Days to Election, and any `liveRateWarnings` amber banner.
- **Needs Attention card:**
  - **Underfilled Shifts (Next 72h):** published events' active shifts `< 50%` full (excluding `no_show` from occupancy), formatted in `org.timezone`, linked to `/app/[orgSlug]/events/[eventId]`.
  - **Captain Candidates (`>= 2` distinct attended shifts — potential volunteer leadership signal):**
    - `admin` / `platform_admin`: count + top list with names, attended shift count, and link to `/app/[orgSlug]/people`.
    - `organizer`: **count only** (no names surfaced).
  - Clean `"No items to flag"` empty state when both lists are empty.

### 8.3 `/app/[orgSlug]/win-plan` — Goal & Pace Tracker
- **Banner when unconfigured:** Default preview notice (`admin` and `platform_admin` at `aal2` see Save button; `organizer` sees read-only view).
- **Zero-rate warning banner:** Explains which live rate hit `0%` past threshold and that the benchmark fallback is active.
- **Goal Worksheet KPI Row:** Win Number, Vote Gap, Required Support IDs, Required Contacts, Required Attempts, Pace Health.
- **Per-Rate Calibration Card:** Shows each of the 3 rates individually with its own badge (`Live Field Log` vs `Plan Benchmark` vs `Fallback: 0% Live`) and threshold progress (`attempts / 50`, `contacts / 25`, `attendances / 5`).
- **Rolling 14-Day Pace Card:** Weekly contacts, support IDs, volunteer attendances (`today - 13 .. today`, `'other'` excluded from attendance pace), **At Current Pace** contacts by Election Day vs. goal, and weekly attendance requirement/gap (replaced by remaining goal summary on Election Day).
- **Turnout Sensitivity Table:** Low (`-5pp`), Base, High (`+5pp`) rows.
- **Goal & Benchmark Form (`admin` or `platform_admin` at `aal2`, disabled when suspended):** Split into **Campaign Basics** and a collapsed **Advanced Benchmarks** section. Live client preview via `src/lib/win-plan.ts`.

### 8.4 `/app/[orgSlug]/field-log`
- **Check-in bridge:** On `/app/[orgSlug]/events/[eventId]`, add a one-click **"Log field results for this shift"** link pointing to `/app/[orgSlug]/field-log?eventId=...&shiftId=...&date=...&volunteers=...` (`date` = shift start date in `org.timezone`; `volunteers` = editable prefill from actual `attended` RSVPs).
- **Log Activity Form (mobile-first):**
  - Validates prefilled `eventId`/`shiftId` against org events/shifts before rendering (ignoring invalid/cross-org params); labels prefilled attendance as editable; shows a non-blocking warning banner if an entry already exists for that `shiftId` (still allowing split logs).
  - Fields: Activity Date (`max={todayInOrgTz}`), Activity Type (`Canvass`, `Phonebank`, `Textbank`, `Other`), Volunteer Attendances, Attempts, Contacts, Support IDs, optional Event/Shift selector, Notes (`maxLength={2000}`, plain text, no-PII helper copy).
  - Inline invariant errors (`Contacts cannot exceed attempts`, `Support IDs cannot exceed contacts`).
  - On `409 idempotency_conflict`: preserves typed inputs, explains an earlier entry was already saved for this submission, and offers **"Update saved entry"** (`PATCH /field-log/[existing_entry.id]`) or **"Save as new entry"** (generates a fresh `idempotencyKey`).
- **Filter Bar:** Date range (`from`/`to`), Activity Type, Event filter, plus **Export CSV** button (admin only, passes active filters to `/api/orgs/[orgSlug]/field-log/export.csv`).
- **Entries Table:** Date, Type, Event title & shift time (joined server-side), Volunteer Attendances, Attempts, Contacts, Support IDs, derived Contact % & ID %, plain-text Notes preview, Edit/Delete actions scoped by role.

---

## 9. Staged Implementation Order

1. **Stage A1 — Migration & Types:** Add `20261227000001_batch_a_win_plan_and_field_log.sql` (2 tables, constraints, 3 indexes, triggers including `trg_events_clear_field_log_links`, RLS, grants, 5 `service_role` RPCs). Run `npx supabase db reset --local` and `npm run db:types:check`.
2. **Stage A2 — Calculation Engine & Validation:** Add `src/lib/win-plan.ts`, `src/lib/validation/win-plan.ts`, and `src/lib/win-plan-data.ts`. Unit-test all formulas, `round6`, per-rate calibration, zero-rate fallback, `'other'` exclusions, Election Day `null` weekly targets, `today - 13` window, and monotonic scenarios.
3. **Stage A3 — API Routes & Paginated CSV Export:** Implement the 7 routes under `src/app/api/orgs/[orgSlug]/win-plan/` and `field-log/`. Integration-test auth, `aal1`/`aal2` (org admin + platform admin), suspended-org rules, idempotency (`200` / `409` with `existing_entry` / suspended replay), future-date & invalid-FK `422`, SQL ownership, >1,000-row aggregation & filtered CSV export, formula neutralization, and `audit_log`.
4. **Stage A4 — Dashboard UI, Navigation & Check-in Bridge:** Update `org-shell-nav.tsx`, add `/win-plan` and `/field-log` (including `409` recovery banner and existing-shift warning), add check-in bridge link on `/events/[eventId]`, and upgrade `/app/[orgSlug]/page.tsx`.
5. **Stage A5 — Acceptance & Verification:** Run `npm run db:types:check && npm run typecheck && npm run lint && npm run build && npm run test`, verify mobile & desktop layout locally against `maple-valley-neighbors`, confirm zero leakage into `anon` / public views.

---

## 10. Acceptance Criteria & Tests

- [ ] **Schema, Triggers & RLS Audit:** `win_plan_settings` and `field_log` have RLS enabled; `anon` has zero privileges; `authenticated` has `SELECT` only; all 5 new RPCs are `service_role`-only with `SET search_path = pg_catalog, public` and reject direct `anon`/`authenticated` calls.
- [ ] **Direct DB RLS Matrix (`aal1` vs `aal2`):** Direct authenticated queries confirm: `organizer` permitted; `admin` at `aal1` denied; `admin` at `aal2` permitted; `platform_admin` at `aal1` denied; `platform_admin` at `aal2` permitted.
- [ ] **`platform_admin` Win Plan Save:** `platform_admin` at `aal2` without an org membership can `PUT /win-plan` (`audit_log.metadata.actor_role = 'platform_admin'`); `platform_admin` at `aal1` is rejected.
- [ ] **Event, Shift & Org Deletion Safety:** Deleting a linked `shift` sets `shift_id = NULL` (keeping `event_id`). Deleting a linked `event` fires `trg_events_clear_field_log_links` and sets both `event_id = NULL` and `shift_id = NULL`. Deleting an `org` with events and linked `field_log` rows succeeds cleanly.
- [ ] **Cross-Tenant & SQL Ownership Isolation:** Org A cannot read/write/export Org B; invalid/cross-org `eventId`/`shiftId` returns `422`; `update_field_log_entry` rejects an organizer editing another user's entry directly in SQL.
- [ ] **Idempotency & Replay Semantics:**
  - Same key + identical payload → `200 { duplicate: true, entry }` (even when org is suspended).
  - Same key + different payload → `409 { code: "idempotency_conflict", existing_entry }`.
  - New insert on suspended org → `403`.
- [ ] **Invariants & Server-Derived Date:** `contacts > attempts`, `supportIds > contacts`, `length(notes) > 2000`, counts `> 1_000_000`, and `activityDate > v_today` (derived in SQL from `orgs.timezone`, not client input) fail with `422`.
- [ ] **>1,000-Row Aggregation & Filtered Export:** Seeding `> 1,000` rows confirms `get_win_plan_aggregates` sums all rows and `/field-log/export.csv` respects filters, returns every matching row, neutralizes formulas, sets `nosniff`/`no-store`, and logs accurate `audit_log.metadata.row_count`.
- [ ] **Zero Live Rate Fallback & Per-Rate Source:** With `25+` contacts and `0` support IDs (or `50+` attempts and `0` contacts, or `5+` attendances and `0` contacts), the affected rate falls back to benchmark with `source = "plan_zero_fallback"` and adds the warning to `liveRateWarnings` without returning `"No Target"`.
- [ ] **Calculation Engine Math:** Unit tests verify default math, `ceilSafe(100 * 1.1) === 110`, per-rate calibration thresholds excluding `'other'` and `volunteers_attended = 0`, `'other'` excluded from `rollingAttendancesPerWeek`, inclusive `today - 13 .. today` window, `campaign_start_date` filtering both totals and calibration, Election Day (`daysRemaining = 0` → `null` weekly targets & `"Election Day"` status) plus past/`1d`/`7d`/`8d` boundaries, and monotonic Low/Base/High scenario ordering (`low <= base <= high`) including `< 0.05` and `> 0.95`.
- [ ] **Needs Attention & Captain Candidates:** `underfilled_shifts` requires `events.status = 'published'`, `< 50%` occupancy, next 72h, and excludes `'no_show'` RSVPs from occupancy. `captain_candidates` requires `COUNT(DISTINCT shift_id) >= 2` (two attended rows on one shift do not qualify), returning names only to `admin`/`platform_admin` and `[]` to `organizer`.
- [ ] **Unsaved Win Plan & Check-in Bridge:** Overview shows `"Set up your Win Plan"` when unsaved (`GET` writes no row). Check-in link pre-fills shift start date in `orgs.timezone`, ignores cross-org query params, and warns when an entry already exists for `shiftId`.
