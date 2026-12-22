# Batch C2 Build Spec: Relationship Calling Engine & Shift Debrief

**Version:** 1.0.1 (Aligned to Depend on Batch C1.5 — Draft for Model Council Audit After C1.5)  
**Target Repo:** `AllPolitics` (`/Users/everettanderson/development/AllPolitics/`)  
**Depends On:** V0.1 Core, Batch A, Batch D, Batch C1 (`9eedbe3`), **Batch C1.5 (CRM Seams: Tags, Saved Segments, Full Contactability & Attribution)**  
**Design Philosophy:** Ship a single, rock-solid Postgres calling engine (`call_scripts` + `call_script_versions`, `call_sessions`, atomic `call_queue_items` leases populated directly from C1.5 Saved Segments, `call_results` with `script_version_id` & `call_duration_sec`) powered by click-to-call (`tel:`) deep links for **Volunteer Recruitment** and **Candidate Call Time**, paired with structured organizer **Shift Debriefs** that upgrade the Weekly Coordinator Digest—while preserving Batch C1's strict financial isolation, Batch D's zero-volunteer-PII digest rule, and a clean versioned seam for Batch B (`voter_outreach`).

---

## 1. Objectives & Explicit Non-Goals

### 1.1 Objectives
1. **Shared Relationship Calling Engine (with Batch B & AI/Experiment Seam):**
   - `call_scripts` + immutable `call_script_versions` (linear text in C2 UI; `graph_json` seam for Batch B branching scripts), `call_sessions` (`session_type IN ('volunteer_recruitment', 'call_time')`; Batch B widens to `'voter_outreach'`), atomic `call_queue_items` leases (`FOR UPDATE SKIP LOCKED`, 10-minute lease TTL, sticky reload, explicit release, `not_before` callbacks, 24h no-answer cooldown), and `call_results` (recording `script_version_id` and `call_duration_sec`).
   - Queue population pulls directly from **Batch C1.5 `saved_segments`**, tags, or manual selection—automatically excluding `do_not_call`, `do_not_contact`, `bad_phone`, and empty phones.
   - Click-to-call (`tel:`) deep links with strict phone sanitization; zero VoIP/telephony coupling.
2. **Two Relationship Calling Modes (Strictly Excluded from Win Plan Voter Totals):**
   - **Volunteer Recruitment (`organizer` or `admin (aal2)`):** Optionally linked to an upcoming `event_id` so the caller can book the supporter into an active shift right from the Call Page, automatically logging a completed `outreach_touch` activity on their CRM timeline.
   - **Candidate Call Time (`admin (aal2)` or `organizer + can_call_time (aal2)`):** Financial-only scripts, sessions, queues, and results; log `donation_pledge` activities directly from the Call Page and copy `orgs.external_donate_url` in one click. Strictly invisible to non-financial organizers.
3. **Structured Organizer Shift Debrief / Field Notes + Upgraded Weekly Coordinator Digest:**
   - Dedicated `shift_debriefs` table capturing `turnout_vibe`, normalized `top_issues` chips, `turf_blockers`, `standout_volunteers` (isolated PII field), and `general_notes` (optionally linked to `field_log`, `event_id`, and/or `shift_id`).
   - Upgrade `get_weekly_digest_stats` and `renderWeeklyDigestEmail` with aggregate debrief counts, vibe breakdown, top issue chips, and non-financial volunteer recruitment call counts—**never** emailing free-text `standout_volunteers`, `turf_blockers`, `general_notes`, or Call Time financial figures.

### 1.2 Explicit Non-Goals (Deferred by Design)
- **No Voter Contact / CSV Voter-File Ingestion / QR Pairing Yet:** Belongs to **Batch B**.
- **No Embedded VoIP / Twilio Dialer or SMS:** Click-to-call (`tel:`) only; SMS remains parked pending A2P 10DLC.
- **No Payment Processing or FEC/State Compliance Filing:** Call Time logs `donation_pledge` records and copies `orgs.external_donate_url` only.
- **No Cloud LLM Extraction of Debriefs:** Deferred until after Batch B; C2 captures clean structured `top_issues` chips first.

---

## 2. Role, Capability & MFA Matrix

| Action / Resource | `supporter` (`person_accounts` only) | `organizer` (`aal1`+) | `organizer` + `can_call_time` (`aal1`) | `organizer` + `can_call_time` (`aal2`) | `admin` (`aal2`) | `platform_admin` (`aal2`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Direct PostgREST `SELECT` on any C2 table | **Denied (0 rows)** | Non-financial rows only | Non-financial rows only | All org rows incl. `call_time` | All org rows | All org rows |
| Volunteer Recruitment Scripts, Sessions, Queue & Calling | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (active org) | Read-only |
| Call Time Scripts, Sessions, Queue, Calling & Pledge Logging | `403` | Hidden / `403` | `403` (`mfa_required` step-up) | Yes (active org) | Yes (active org) | Read-only |
| Create / Edit Own Shift Debriefs | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (any debrief, active org) | Read-only |
| Delete Shift Debriefs / Archive Call Sessions | `403` | `403` | `403` | `403` | Yes (active org) | `403` |

---

## 3. Database Schema & Migration (`supabase/migrations/20261231000001_batch_c2_calling_and_debriefs.sql`)

*(Tags, Saved Segments, `do_not_call`, `do_not_contact`, and `bad_phone` are already in place from Batch C1.5.)*

### 3.1 Calling Engine Tables

#### `public.call_scripts` & `public.call_script_versions` (Versioned Seam for Batch B)
```sql
CREATE TABLE public.call_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  script_type text NOT NULL CHECK (script_type IN ('volunteer_recruitment', 'call_time')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  current_version_number integer NOT NULL DEFAULT 1 CHECK (current_version_number >= 1),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (id, org_id, script_type)
);

CREATE TABLE public.call_script_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  script_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 8000),
  graph_json jsonb, -- NULL in C2 linear scripts; structured branching graph in Batch B
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (script_id, version_number),
  FOREIGN KEY (script_id, org_id) REFERENCES public.call_scripts(id, org_id) ON DELETE CASCADE
);

CREATE INDEX call_scripts_org_type_status_idx
  ON public.call_scripts (org_id, script_type, status, updated_at DESC);
```
- Updating a script's body inserts a new immutable `call_script_versions` row (`version_number = current_version_number + 1`), so historical `call_results` always reference the exact script version read on that call.

#### `public.call_sessions`
```sql
CREATE TABLE public.call_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 140),
  script_id uuid,
  source_segment_id uuid,
  target_event_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'paused', 'completed')),
  max_attempts smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (id, org_id),
  CONSTRAINT call_sessions_target_event_type_check
    CHECK (target_event_id IS NULL OR session_type = 'volunteer_recruitment'),
  FOREIGN KEY (script_id, org_id, session_type)
    REFERENCES public.call_scripts(id, org_id, script_type) ON DELETE SET NULL (script_id),
  FOREIGN KEY (source_segment_id, org_id)
    REFERENCES public.saved_segments(id, org_id) ON DELETE SET NULL (source_segment_id),
  FOREIGN KEY (target_event_id, org_id)
    REFERENCES public.events(id, org_id) ON DELETE SET NULL (target_event_id)
);

CREATE INDEX call_sessions_org_type_status_idx
  ON public.call_sessions (org_id, session_type, status, created_at DESC);
```

#### `public.call_queue_items`
```sql
CREATE TABLE public.call_queue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  person_id uuid NOT NULL,
  priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN -100 AND 100),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'leased', 'completed', 'skipped', 'dnc_suppressed')
  ),
  leased_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lease_expires_at timestamptz,
  not_before timestamptz,
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_disposition text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  UNIQUE (session_id, person_id),
  CONSTRAINT call_queue_lease_consistency_check CHECK (
    (status = 'leased' AND leased_by IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'leased' AND leased_by IS NULL AND lease_expires_at IS NULL)
  ),
  FOREIGN KEY (session_id, org_id) REFERENCES public.call_sessions(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX call_queue_claim_idx
  ON public.call_queue_items (session_id, status, priority DESC, attempt_count ASC, created_at ASC, id ASC)
  WHERE status IN ('pending', 'leased');

CREATE INDEX call_queue_org_person_idx
  ON public.call_queue_items (org_id, person_id)
  WHERE status IN ('pending', 'leased');
```

#### `public.call_results`
```sql
ALTER TABLE public.supporter_activities ADD CONSTRAINT supporter_activities_id_org_key UNIQUE (id, org_id);

CREATE TABLE public.call_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  queue_item_id uuid NOT NULL,
  person_id uuid NOT NULL,
  caller_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  caller_person_id uuid,
  script_version_id uuid,
  call_duration_sec integer CHECK (call_duration_sec IS NULL OR (call_duration_sec >= 0 AND call_duration_sec <= 14400)),
  disposition text NOT NULL CHECK (
    disposition IN (
      'answered_positive',
      'answered_neutral',
      'answered_declined',
      'left_voicemail',
      'no_answer',
      'callback',
      'wrong_number',
      'do_not_call'
    )
  ),
  notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  callback_at timestamptz,
  pledge_amount_cents integer CHECK (
    pledge_amount_cents IS NULL OR (pledge_amount_cents > 0 AND pledge_amount_cents <= 100000000)
  ),
  rsvp_shift_id uuid,
  supporter_activity_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT call_results_callback_check CHECK (
    (disposition = 'callback' AND callback_at IS NOT NULL)
    OR (disposition <> 'callback' AND callback_at IS NULL)
  ),
  FOREIGN KEY (session_id, org_id) REFERENCES public.call_sessions(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (queue_item_id, org_id) REFERENCES public.call_queue_items(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (caller_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (caller_person_id),
  FOREIGN KEY (script_version_id, org_id) REFERENCES public.call_script_versions(id, org_id) ON DELETE SET NULL (script_version_id),
  FOREIGN KEY (rsvp_shift_id, org_id) REFERENCES public.shifts(id, org_id) ON DELETE SET NULL (rsvp_shift_id),
  FOREIGN KEY (supporter_activity_id, org_id) REFERENCES public.supporter_activities(id, org_id) ON DELETE SET NULL (supporter_activity_id)
);

CREATE INDEX call_results_org_session_idx ON public.call_results (org_id, session_id, created_at DESC);
CREATE INDEX call_results_org_person_idx ON public.call_results (org_id, person_id, created_at DESC);
```

### 3.2 Structured Organizer Shift Debriefs (`public.shift_debriefs`)
```sql
ALTER TABLE public.field_log ADD CONSTRAINT field_log_id_org_key UNIQUE (id, org_id);

CREATE TABLE public.shift_debriefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  author_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  field_log_id uuid,
  event_id uuid,
  shift_id uuid,
  debrief_date date NOT NULL,
  ward_precinct text CHECK (ward_precinct IS NULL OR char_length(ward_precinct) <= 64),
  turnout_vibe text NOT NULL CHECK (turnout_vibe IN ('strong', 'steady', 'tough')),
  top_issues text[] NOT NULL DEFAULT '{}' CHECK (cardinality(top_issues) <= 10),
  turf_blockers text NOT NULL DEFAULT '' CHECK (char_length(turf_blockers) <= 1000),
  standout_volunteers text NOT NULL DEFAULT '' CHECK (char_length(standout_volunteers) <= 1000),
  general_notes text NOT NULL DEFAULT '' CHECK (char_length(general_notes) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_debriefs_shift_requires_event CHECK (shift_id IS NULL OR event_id IS NOT NULL),
  FOREIGN KEY (field_log_id, org_id) REFERENCES public.field_log(id, org_id) ON DELETE SET NULL (field_log_id),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE SET NULL (event_id),
  FOREIGN KEY (shift_id, event_id, org_id) REFERENCES public.shifts(id, event_id, org_id) ON DELETE SET NULL (shift_id)
);

CREATE INDEX shift_debriefs_org_date_idx ON public.shift_debriefs (org_id, debrief_date DESC, created_at DESC);
```
- Extend `private.clear_field_log_links_on_event_delete()` (or add a companion `BEFORE DELETE ON public.events` trigger) to clear `event_id = NULL, shift_id = NULL` on `public.shift_debriefs`.

### 3.3 RLS & Explicit Grants
- All 6 new tables: `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT SELECT TO authenticated`, `GRANT ALL TO service_role`.
- `shift_debriefs`: `SELECT` for `private.is_platform_admin() OR private.user_org_role(org_id) IN ('admin', 'organizer')`.
- `call_scripts`, `call_script_versions`, `call_sessions`, `call_queue_items`, `call_results`: `SELECT` for `private.can_access_org_financials(org_id)` OR (`private.user_org_role(org_id) = 'organizer'` on non-`call_time` rows only).
- Supporters (`person_accounts` only): **0 rows**.

---

## 4. Calling Engine Invariants & CRM Integration

1. **Queue Population (`populate_call_session_queue`):** Accepts `segment_id` (from C1.5 `saved_segments`) and/or explicit `person_ids[]` (capped at `500`/call). Automatically skips `people.do_not_call = true`, `people.do_not_contact = true`, `people.bad_phone = true`, or empty `people.phone`.
2. **Atomic Lease Claim (`claim_next_call_queue_item`):** Sticky 10-minute lease on reload; `FOR UPDATE SKIP LOCKED` otherwise; live re-checks `do_not_call`/`do_not_contact`/`bad_phone` on `people` before leasing.
3. **Result Recording (`record_call_result`):**
   - Verifies caller holds the lease (`leased_by = p_actor_user_id`), records `script_version_id` and `call_duration_sec`.
   - `do_not_call` → sets `people.do_not_call = true, do_not_call_at = now()` and suppresses all other pending/leased queue items for `(org_id, person_id)` org-wide.
   - `wrong_number` → sets `people.bad_phone = true` and marks queue item `'completed'`.
   - `callback` → requeues with `not_before = p_callback_at` (within 30 days) if `attempt_count < max_attempts`.
   - `no_answer` / `left_voicemail` → requeues with 24h cooldown if `attempt_count < max_attempts`.
   - `volunteer_recruitment` → logs completed `outreach_touch` in `supporter_activities` (and optional atomic shift RSVP if `rsvp_shift_id` provided).
   - `call_time` → logs `donation_pledge` (`status = 'planned'`) if `pledge_amount_cents IS NOT NULL`; **never** creates a non-financial `outreach_touch` (prevents side-channel leakage to non-financial organizers).
4. **Phone Sanitization (`sanitizePhoneForTelHref`):** Strictly `^\+?[0-9]{7,15}$` → `tel:<normalized>` or `null`.
5. **Upgraded Weekly Coordinator Digest:** Adds `last_7d_debriefs` (`debrief_count`, `vibe_counts`, top 5 `top_issues` chips) and `last_7d_volunteer_calls` (`attempts`, `connected`, `rsvps_booked`) — zero volunteer PII, zero `standout_volunteers`/`general_notes`, zero Call Time data.

---

## 5. Staged Antigravity Implementation Plan (5 Stages)

- **Stage C2-1:** Migration (`20261231000001_batch_c2_calling_and_debriefs.sql`), regenerated `database.types.ts`, Stage 7 table/RPC audit update, DB/RLS/lease-concurrency tests.
- **Stage C2-2:** Validation (`src/lib/validation/calling.ts`, `src/lib/phone.ts`) + Call Scripts (versioned), Call Sessions, and Segment-backed Queue Population APIs + tests.
- **Stage C2-3:** Live Calling Lease/Release/Result APIs (inline shift RSVP, pledge logging, DNC & `bad_phone` cascade) + Shift Debrief APIs + upgraded Weekly Coordinator Digest + tests.
- **Stage C2-4:** Calling Hub (`/app/[orgSlug]/calling`), Live Call Page (`/app/[orgSlug]/calling/[sessionId]`), Call Time history on Supporter Profile (`aal2` financial-gated), and Shift Debrief UI on `/app/[orgSlug]/field-log`; verify `typecheck`, `lint`, and `next build`.
- **Stage C2-5:** End-to-end Batch C2 acceptance tests + full regression gate (`db reset`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test` solo).
