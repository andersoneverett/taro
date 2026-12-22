# Batch C2 Build Spec: Relationship Calling Engine & Shift Debrief

**Version:** 1.1 (Council-Audited & Hardened — Ready for Freeze After Batch C1.5 Closes)  
**Target Repo:** `AllPolitics` (`/Users/everettanderson/development/AllPolitics/`)  
**Depends On:** V0.1 Core, Batch A, Batch D, Batch C1 (`9eedbe3`), **Batch C1.5 (CRM Seams: Tags, Saved Segments, Full Contactability & Attribution)**  
**Design Philosophy:** Ship a lean, concurrency-safe Postgres calling engine (`call_scripts` + archive-only `call_script_versions`, `call_sessions`, atomic org-wide-safe `call_queue_items` leases populated from C1.5 Saved Segments, idempotent `call_results` with click-to-call `tel:` deep links) for **Volunteer Recruitment** and **Candidate Call Time**, paired with structured organizer **Shift Debriefs** feeding provably zero-PII controlled issue tags into the Weekly Coordinator Digest.

*(Batch B Seam Note: Batch C2's calling tables target `people` (`person_id NOT NULL`). Batch B Voter Outreach will reuse the exact same lease state machine, idempotency pattern, and `call_script_versions` engine—extending scripts with branching graphs and adding voter-scoped queue/result tables so cold voter files never touch `people`.)*

---

## Changelog (v1.0.1 → v1.1 — Model Council Findings Resolved)

1. **Closed Financial-Segment Leak Into Volunteer Recruitment Queues (Model 1 #1, Model 3 #4):**
   - `populate_call_session_queue` strictly rejects any `saved_segments` row where `requires_financial_access = true` for a `volunteer_recruitment` session (`42501` — **even when called by an `admin`**), preventing donor lists from ever surfacing to non-financial organizers.
2. **Denormalized `script_type` / `session_type` With Composite FKs for Auditable RLS & Structural Integrity (Model 1 #3/#4, Model 2 #2/#3/#4, Model 3 #1):**
   - Added `script_type` to `call_script_versions` with composite FK `(script_id, org_id, script_type) REFERENCES call_scripts(id, org_id, script_type)`.
   - Added `session_type` to `call_queue_items` and `call_results`, with `call_results` referencing `call_queue_items(id, session_id, person_id, org_id, session_type)`—structurally preventing mismatched person/session/type results, enforcing `(pledge_amount_cents IS NULL OR session_type = 'call_time')` and `(rsvp_shift_id IS NULL OR session_type = 'volunteer_recruitment')`, and giving every table a direct, fast, auditable RLS policy.
3. **Full Explicit `service_role`-Only RPC Contracts, Idempotency, Heartbeat & Org-Wide Single-Lease Guard (Model 1 #2/#5/#6/#9, Model 3 #2/#3/#5):**
   - Added `idempotency_key` + `UNIQUE (org_id, idempotency_key)` on `call_results` (same payload replays cleanly; different payload returns `409 idempotency_conflict`).
   - Added `heartbeat_call_queue_lease` (extends active lease by +10 min) and org-wide single-lease guard in `claim_next_call_queue_item` (`NOT EXISTS` active unexpired lease for `(org_id, person_id)` in any session).
   - Added `BEFORE UPDATE OF leased_by ON public.call_queue_items` trigger (`private.release_lease_on_caller_null`) so `auth.users` deletion (`ON DELETE SET NULL`) cleanly releases active leases to `'pending'` without violating `call_queue_lease_consistency_check`.
   - Scripts are **archive-only** (no hard delete RPC) and `update_call_script` locks the script row `FOR UPDATE` before incrementing `current_version_number`.
4. **Fixed CRM Pollution, Attempt/Callback Rules & Real Atomic Inline Shift RSVP (Model 1 #7/#8/Medium, Model 3 #5/#6/#7):**
   - Volunteer recruitment calls log a completed `outreach_touch` (`visibility = 'staff_only'`) **only** on connected dispositions (`answered_positive`, `answered_neutral`, `answered_declined`)—never on `no_answer`, `left_voicemail`, `wrong_number`, `callback`, or `do_not_call`.
   - `callback` gets one grace attempt (`attempt_count <= max_attempts`) so a requested callback isn't silently dropped.
   - Inline shift RSVP reuses the full atomic shift-lock, capacity check, `event_manage_tokens` insert (pre-generated in Node), and `email_outbox` `confirm` enqueue path; if the shift is full, rolls back without recording the call and **preserves the caller's lease** so they can choose another shift.
5. **Provably Zero-PII Weekly Digest & Lean Scope Trims (Model 1 Medium/Scope, Model 2 #6, Model 3 #8/#10/#12/#13):**
   - Split `shift_debriefs` issues into controlled enum `issue_tags text[]` (the **only** issue field emailed in the Weekly Digest) + authenticated-only free-text `issue_notes`.
   - Dropped unused `graph_json`, `priority`, and `call_duration_sec` (not measurable via `tel:` links); aligned session status to `('draft', 'active', 'paused', 'completed')`; specified phone normalization (strip formatting/extensions, `+1` default for 10-digit US numbers) before `tel:` validation.

---

## 1. Objectives & Explicit Non-Goals

### 1.1 Objectives
1. **Shared Relationship Calling Engine:** `call_scripts` + archive-only `call_script_versions`, `call_sessions`, atomic org-wide-safe `call_queue_items` leases (populated from C1.5 `saved_segments` and/or explicit `person_ids[]`), and idempotent `call_results` using sanitized click-to-call (`tel:`) deep links.
2. **Two Relationship Calling Modes (Excluded from Win Plan Voter Totals):**
   - **Volunteer Recruitment (`organizer` or `admin (aal2)`):** Optionally linked to `target_event_id` for atomic one-click shift RSVP + confirmation email enqueue right from the Call Page; connected calls log `outreach_touch` (`staff_only`) to the CRM timeline.
   - **Candidate Call Time (`admin (aal2)` or `organizer + can_call_time (aal2)`):** Finance-isolated scripts, sessions, queues, and results; logs `donation_pledge` (`status = 'planned'`, `visibility = 'staff_only'`) and offers one-click copy of `orgs.external_donate_url`.
3. **Structured Organizer Shift Debriefs & Upgraded Zero-PII Weekly Coordinator Digest:** `shift_debriefs` capturing `turnout_vibe`, controlled `issue_tags[]`, `issue_notes`, `turf_blockers`, `standout_volunteers` (isolated PII field, authenticated dashboard only), and `general_notes`, upgrading the Weekly Digest with aggregate vibe counts, controlled issue-tag counts, and non-financial volunteer call metrics.

### 1.2 Explicit Non-Goals
- **No Voter Contact, Branching Scripts (`graph_json`), or QR Pairing Yet:** Belongs to **Batch B**.
- **No Embedded VoIP / Twilio Dialer or SMS:** Click-to-call (`tel:`) only.
- **No Payment Processing, FEC Filing, or Cloud LLM Debrief Extraction.**

---

## 2. Role, Capability & MFA Matrix

| Action / Resource | `supporter` (`person_accounts` only) | `organizer` (`aal1`+) | `organizer` + `can_call_time` (`aal1`) | `organizer` + `can_call_time` (`aal2`) | `admin` (`aal2`) | `platform_admin` (`aal2`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Direct PostgREST `SELECT` on all 6 C2 tables | **Denied (0 rows)** | Non-`call_time` rows only | Non-`call_time` rows only | All org rows incl. `call_time` | All org rows | All org rows |
| Volunteer Recruitment Scripts, Sessions, Queue, Claim & Results | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (active org) | Read-only |
| Call Time Scripts, Sessions, Queue, Claim, Results & Pledges | `403` | Hidden / `403` | `403` (`mfa_required` step-up) | Yes (active org) | Yes (active org) | Read-only |
| Archive Scripts / Close (`completed`) Any Call Session | `403` | `403` | `403` | `403` | Yes (active org) | `403` |
| Create / Edit Own Shift Debriefs | `403` | Yes (active org) | Yes (active org) | Yes (active org) | Yes (any debrief, active org) | Read-only |
| Delete Shift Debriefs | `403` | `403` | `403` | `403` | Yes (active org) | `403` |

---

## 3. Database Schema & Migration (`supabase/migrations/20261231000001_batch_c2_calling_and_debriefs.sql`)

*(Verified existing composite unique keys in Stage 1 `20261221000001`: `events(id, org_id)`, `shifts(id, org_id)`, `shifts(id, event_id, org_id)`, `people(id, org_id)`; Batch C1.5 adds `saved_segments(id, org_id)`. This migration adds `UNIQUE (id, org_id)` to `supporter_activities` and `field_log`.)*

### 3.1 Calling Engine Tables
```sql
ALTER TABLE public.supporter_activities ADD CONSTRAINT supporter_activities_id_org_key UNIQUE (id, org_id);
ALTER TABLE public.field_log ADD CONSTRAINT field_log_id_org_key UNIQUE (id, org_id);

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
  script_type text NOT NULL CHECK (script_type IN ('volunteer_recruitment', 'call_time')),
  version_number integer NOT NULL CHECK (version_number >= 1),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 8000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id, script_type),
  UNIQUE (script_id, version_number),
  FOREIGN KEY (script_id, org_id, script_type)
    REFERENCES public.call_scripts(id, org_id, script_type) ON DELETE CASCADE
);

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
  UNIQUE (id, org_id, session_type),
  CONSTRAINT call_sessions_target_event_type_check
    CHECK (target_event_id IS NULL OR session_type = 'volunteer_recruitment'),
  CONSTRAINT call_sessions_closed_at_check
    CHECK ((status = 'completed' AND closed_at IS NOT NULL) OR (status <> 'completed' AND closed_at IS NULL)),
  FOREIGN KEY (script_id, org_id, session_type)
    REFERENCES public.call_scripts(id, org_id, script_type) ON DELETE RESTRICT,
  FOREIGN KEY (source_segment_id, org_id)
    REFERENCES public.saved_segments(id, org_id) ON DELETE SET NULL (source_segment_id),
  FOREIGN KEY (target_event_id, org_id)
    REFERENCES public.events(id, org_id) ON DELETE SET NULL (target_event_id)
);

CREATE TABLE public.call_queue_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  person_id uuid NOT NULL,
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
  UNIQUE (id, session_id, person_id, org_id, session_type),
  UNIQUE (session_id, person_id),
  CONSTRAINT call_queue_lease_consistency_check CHECK (
    (status = 'leased' AND leased_by IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'leased' AND leased_by IS NULL AND lease_expires_at IS NULL)
  ),
  FOREIGN KEY (session_id, org_id, session_type)
    REFERENCES public.call_sessions(id, org_id, session_type) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id)
    REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX call_queue_claim_idx
  ON public.call_queue_items (session_id, status, attempt_count ASC, created_at ASC, id ASC)
  WHERE status IN ('pending', 'leased');

CREATE INDEX call_queue_org_person_active_idx
  ON public.call_queue_items (org_id, person_id, lease_expires_at)
  WHERE status IN ('pending', 'leased');

-- Safely release active leases if a caller auth.users row is deleted (prevents CHECK violation)
CREATE OR REPLACE FUNCTION private.release_lease_on_caller_null()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.leased_by IS NULL AND NEW.status = 'leased' THEN
    NEW.status := 'pending';
    NEW.lease_expires_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_call_queue_release_on_caller_null
  BEFORE UPDATE OF leased_by ON public.call_queue_items
  FOR EACH ROW EXECUTE FUNCTION private.release_lease_on_caller_null();

CREATE TABLE public.call_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  session_type text NOT NULL CHECK (session_type IN ('volunteer_recruitment', 'call_time')),
  queue_item_id uuid NOT NULL,
  person_id uuid NOT NULL,
  caller_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  caller_person_id uuid,
  script_version_id uuid,
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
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
  UNIQUE (org_id, idempotency_key),
  CONSTRAINT call_results_callback_check CHECK (
    (disposition = 'callback' AND callback_at IS NOT NULL)
    OR (disposition <> 'callback' AND callback_at IS NULL)
  ),
  CONSTRAINT call_results_pledge_type_check CHECK (
    pledge_amount_cents IS NULL OR session_type = 'call_time'
  ),
  CONSTRAINT call_results_rsvp_type_check CHECK (
    rsvp_shift_id IS NULL OR session_type = 'volunteer_recruitment'
  ),
  FOREIGN KEY (queue_item_id, session_id, person_id, org_id, session_type)
    REFERENCES public.call_queue_items(id, session_id, person_id, org_id, session_type) ON DELETE CASCADE,
  FOREIGN KEY (caller_person_id, org_id)
    REFERENCES public.people(id, org_id) ON DELETE SET NULL (caller_person_id),
  FOREIGN KEY (script_version_id, org_id, session_type)
    REFERENCES public.call_script_versions(id, org_id, script_type) ON DELETE RESTRICT,
  FOREIGN KEY (rsvp_shift_id, org_id)
    REFERENCES public.shifts(id, org_id) ON DELETE SET NULL (rsvp_shift_id),
  FOREIGN KEY (supporter_activity_id, org_id)
    REFERENCES public.supporter_activities(id, org_id) ON DELETE SET NULL (supporter_activity_id)
);

CREATE INDEX call_results_org_session_idx ON public.call_results (org_id, session_id, created_at DESC);
CREATE INDEX call_results_org_person_idx ON public.call_results (org_id, person_id, created_at DESC);
```

### 3.2 Structured Organizer Shift Debriefs (`public.shift_debriefs`)
```sql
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
  -- Controlled issue taxonomy ONLY (provably zero-PII for Weekly Coordinator Digest)
  issue_tags text[] NOT NULL DEFAULT '{}' CHECK (
    cardinality(issue_tags) <= 6
    AND issue_tags <@ ARRAY[
      'economy_cost_of_living',
      'housing',
      'education_schools',
      'healthcare',
      'taxes',
      'public_safety',
      'transit_infrastructure',
      'environment_climate',
      'voting_rights',
      'local_services',
      'other'
    ]::text[]
  ),
  issue_notes text NOT NULL DEFAULT '' CHECK (char_length(issue_notes) <= 1000),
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
- Companion `BEFORE DELETE ON public.events` trigger clears `event_id = NULL, shift_id = NULL` on `public.shift_debriefs`.

### 3.3 Direct, Auditable RLS Policies (All 6 Tables)
- Every table: `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT SELECT TO authenticated`, `GRANT ALL TO service_role`.
- `call_scripts` & `call_script_versions`: `private.can_access_org_financials(org_id) OR (private.user_org_role(org_id) = 'organizer' AND script_type <> 'call_time')`.
- `call_sessions`, `call_queue_items`, `call_results`: `private.can_access_org_financials(org_id) OR (private.user_org_role(org_id) = 'organizer' AND session_type <> 'call_time')`.
- `shift_debriefs`: `private.is_platform_admin() OR private.user_org_role(org_id) IN ('admin', 'organizer')` (authenticated staff-only; `standout_volunteers` and all free-text fields never leave the authenticated dashboard).
- Supporters (`person_accounts` only): **0 rows** on all 6 tables.

---

## 4. Explicit Server-Only RPC Contracts (`service_role` only)

All 13 RPCs revoke `PUBLIC, anon, authenticated`, grant `EXECUTE` strictly to `service_role`, verify `(p_actor_user_id, p_actor_aal)` in SQL using NULL-safe `coalesce(..., false)`, and write scrubbed `audit_log` entries:

| RPC | Actor, Authorization & Core Invariants |
| :--- | :--- |
| `create_call_script(p_org_id, p_actor_user_id, p_actor_aal, p_script_type, p_title, p_body)` | Active org; `call_time` requires `actor_can_access_org_financials`, else `organizer`/`admin (aal2)`. Inserts `call_scripts` + version `1` in `call_script_versions`. |
| `update_call_script(p_org_id, p_actor_user_id, p_actor_aal, p_script_id, p_title, p_body, p_status)` | Locks script row `FOR UPDATE`; verifies stored `script_type` auth (archiving requires `admin (aal2)`). If `p_body` changed, inserts immutable `current_version_number + 1` in `call_script_versions`. Scripts are archive-only (never deleted). |
| `create_call_session(p_org_id, p_actor_user_id, p_actor_aal, p_session_type, p_title, p_script_id, p_source_segment_id, p_target_event_id, p_max_attempts)` | Active org; `call_time` requires `actor_can_access_org_financials`. If `p_source_segment_id` set, verifies segment belongs to `p_org_id` AND rejects `requires_financial_access = true` on `volunteer_recruitment` sessions (`42501`, even for `admin`). |
| `update_call_session(p_org_id, p_actor_user_id, p_actor_aal, p_session_id, p_title, p_script_id, p_status, p_max_attempts)` | Active org; closing (`completed`) requires `admin (aal2)` or session creator (`admin (aal2)` for any), sets `closed_at = now()`, and releases all `'leased'` items back to `'pending'`; reopening clears `closed_at = NULL`. |
| `populate_call_session_queue(p_org_id, p_actor_user_id, p_actor_aal, p_session_id, p_segment_id, p_person_ids, p_limit DEFAULT 500)` | Active org; verifies session auth; rejects `segment.requires_financial_access = true` on `volunteer_recruitment` (`42501`, even for `admin`). Union of C1.5 `private.segment_matching_people` + verified org `p_person_ids[]` (point-in-time snapshot, capped at `500` newly inserted rows per call). Skips `do_not_call`, `do_not_contact`, `bad_phone`, empty `phone`, and existing `(session_id, person_id)` rows. Returns `{ added, skipped_already_queued, skipped_dnc, skipped_bad_phone, skipped_no_phone, remaining_eligible }`. |
| `claim_next_call_queue_item(p_org_id, p_actor_user_id, p_actor_aal, p_session_id)` | Active org + `session.status = 'active'`; verifies session auth. Sticky reload: if caller already holds an active unexpired lease in `p_session_id`, extends `lease_expires_at = now() + 10m` and returns it. Otherwise claims top eligible row (`FOR UPDATE SKIP LOCKED`) where `((status = 'pending' AND (not_before IS NULL OR not_before <= now())) OR (status = 'leased' AND lease_expires_at <= now()))` AND **`NOT EXISTS` an active unexpired lease for `(org_id, person_id)` in ANY session**; live-checks `people.do_not_call`/`do_not_contact`/`bad_phone`/`phone` (marking `dnc_suppressed`/`skipped` if newly ineligible). |
| `heartbeat_call_queue_lease(p_org_id, p_actor_user_id, p_actor_aal, p_queue_item_id)` | Active org + active session + session auth; if row is still `status = 'leased' AND leased_by = p_actor_user_id`, extends `lease_expires_at = now() + 10m`; else raises `409 lease_lost`. |
| `release_call_queue_lease(p_org_id, p_actor_user_id, p_actor_aal, p_queue_item_id)` | Caller holding the lease (or `admin (aal2)`) resets item to `status = 'pending'`, clearing `leased_by` and `lease_expires_at`. |
| `record_call_result(p_org_id, p_actor_user_id, p_actor_aal, p_queue_item_id, p_idempotency_key, p_disposition, p_notes, p_callback_at, p_pledge_amount_cents, p_rsvp_shift_id, p_manage_token_id, p_manage_hash, p_manage_key_ver)` | **Step 1 (Idempotency):** Check `(org_id, idempotency_key)` first — matching payload returns `{ status: 'duplicate', result }`; mismatched payload raises `409 idempotency_conflict`. **Step 2 (Auth & Lease):** Active org, active session, live session auth (catches revoked `can_call_time` mid-call!), lock queue item `FOR UPDATE`; require `status = 'leased' AND leased_by = p_actor_user_id` (else `409 lease_lost` or `409 dnc_suppressed`). Derive `caller_person_id` from `person_accounts` and `script_version_id` from `session.script_id` current version. **Step 3 (Inline RSVP if `p_rsvp_shift_id` set):** Lock shift `FOR UPDATE`, verify belongs to `session.target_event_id`, `status = 'active'`, `ends_at > now()`, check capacity (if full, raise `shift_full` rolling back result while **preserving caller lease**!), upsert confirmed `rsvps` (idempotent if already confirmed/attended), insert `event_manage_tokens`, enqueue `confirm` in `email_outbox`. **Step 4 (CRM & Queue Transitions):** Increment `attempt_count`; `do_not_call` → mark `people.do_not_call = true, do_not_call_at = now()` and suppress all pending/leased org queue items; `wrong_number` → mark `people.bad_phone = true` + `completed`; `callback` (valid `now() < callback_at <= now() + 30d`) → requeue with `not_before = callback_at` if `attempt_count <= max_attempts` (1 grace attempt), else `completed`; `no_answer`/`left_voicemail` → requeue with `not_before = now() + 24h` if `attempt_count < max_attempts`, else `completed`; `answered_*` → `completed` (+ `outreach_touch` `staff_only` activity for `volunteer_recruitment` ONLY). For `call_time` with `pledge_amount_cents`: insert `donation_pledge` (`planned`, `staff_only`; activity is live source of truth, `call_results.pledge_amount_cents` is snapshot). Never create `outreach_touch` on `call_time` calls. |
| `get_call_session_summary(p_org_id, p_actor_user_id, p_actor_aal, p_session_id)` | Staff read (financial auth for `call_time`); queue counts by status, disposition breakdown, shifts booked (`volunteer_recruitment`), total pledged cents (`call_time` only). |
| `create_shift_debrief`, `update_shift_debrief`, `delete_shift_debrief` | Active org; `debrief_date <= org_today`; organizers create and edit **only their own** (`author_user_id = p_actor_user_id`); `admin (aal2)` edits or deletes any org debrief; `platform_admin` read-only. |
| `get_weekly_digest_stats(p_org_id)` (upgraded) | Appends `last_7d_debriefs` (`debrief_count`, `vibe_counts`, top 5 controlled `issue_tags` counts — **zero** `issue_notes`, `turf_blockers`, `standout_volunteers`, or `general_notes`) and `last_7d_volunteer_calls` (`attempts` = total `volunteer_recruitment` `call_results`, `connected` = `answered_*` count, `rsvps_booked` = `rsvp_shift_id IS NOT NULL` count — strictly zero `call_time` data). |

### Phone Sanitization (`src/lib/phone.ts`)
- `sanitizePhoneForTelHref(raw: string | null): string | null`: strips whitespace, parentheses, hyphens, dots, and trailing extensions (`x123`, `ext 45`); if 10 ASCII digits without `+`, prefixes `+1`; validates `^\+[0-9]{7,15}$` (or `^[0-9]{7,15}$`); returns `tel:<normalized>` or `null`.

---

## 5. Staged Antigravity Implementation Plan (5 Stages — Starts After C1.5 Closes)

- **Stage C2-1:** Migration (`20261231000001_batch_c2_calling_and_debriefs.sql`), regenerated `database.types.ts`, Stage 7 table/RPC audit update, `tests/db/batch-c2-schema-rls.test.ts` (direct PostgREST 0-row tests across all 6 tables for `supporter` and non-financial `organizer`; financial segment rejected on recruitment queue even for `admin`; org-wide cross-session single-lease guard; `record_call_result` idempotency replay + `409` conflict; revoked `can_call_time` fails mid-call save; `auth.users` deletion releases active lease cleanly; `no_answer`/`wrong_number` do NOT create `outreach_touch`).
- **Stage C2-2:** Validation (`src/lib/validation/calling.ts`, `src/lib/phone.ts`) + Archive-only Versioned Scripts, Sessions, and Segment-Backed Queue Population APIs + tests.
- **Stage C2-3:** Live Calling Claim/Heartbeat/Release/Record APIs (incl. atomic inline shift RSVP + `shift_full` lease preservation + pledge logging + DNC cascade) + Shift Debrief APIs + upgraded zero-PII Weekly Coordinator Digest + tests.
- **Stage C2-4:** Calling Hub (`/app/[orgSlug]/calling`), Live Call Page (`/app/[orgSlug]/calling/[sessionId]` with 5-minute lease heartbeat, `tel:` link, inline shift RSVP / pledge logging, and clean `lease_lost`/`dnc_suppressed` banners), Call Time history on Supporter Profile (`aal2` financial-gated), and Shift Debrief UI on `/app/[orgSlug]/field-log`; verify `typecheck`, `lint`, and `next build`.
- **Stage C2-5:** End-to-end Batch C2 acceptance tests + full regression gate (`db reset`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test` solo).
