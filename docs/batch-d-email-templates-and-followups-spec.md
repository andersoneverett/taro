# AllPolitics Batch D Build Specification — Lean Editable Email Templates, Post-Shift Follow-Ups & Weekly Coordinator Digest

**Version:** 1.2 (Frozen Implementation Spec — Final Council Amendments Incorporated)  
**Status:** Frozen & Ready for Stage D1 Implementation  
**Scope:** Strictly additive migration on top of **AllPolitics V0.1 + Batch A** (`main` at `217bb04`: `win_plan_settings`, `field_log`, `get_win_plan_aggregates`, `computeWinPlanSummary`)  
**Legacy Reference:** Retires Taro Master Sheet `Templates` tab, `sendPostShiftFollowups_`, and `sendWeeklyDigest` (`apps-script/Code.gs`) into Postgres as the single system of record, while establishing the baseline template store for Batch C volunteer email experiments.

---

## Changelog (v1.1 → v1.2 — Final Freeze)

- **Signed digest unsubscribe token & scanner-safe `GET` (M1 #1, M3 #1/#2):** Changed digest unsubscribe token format to `${orgId}.${keyVersion}.${mac}` (where `mac = deriveRawToken({ purpose: "digest_unsubscribe", keyVersion, rowId: orgId, secrets })`, verified with `timingSafeEqual`) so `/unsubscribe/digest/[token]` resolves `orgId` without needing a backfilled hash column. Made `GET /unsubscribe/digest/[token]` strictly read-only (renders confirmation button only; never mutates on mail-scanner prefetch) and `POST` perform the opt-out.
- **Complete atomic payload freeze + 24h idempotency cutoff + PII scrub (M1 #2, M2 C1, M3 #3/#6):** Unified all four queue tables (`email_outbox`, `reminder_sends`, `followup_sends`, `weekly_digest_sends`) on `rendered_payload jsonb` + `payload_frozen_at timestamptz` storing the **complete verbatim Resend request** (`from`, `to`, `subject`, `html`, `text`, `reply_to`, `headers`, and `attachments`). Persisted via atomic first-writer-wins (`WHERE id = $1 AND payload_frozen_at IS NULL`; losing worker reloads the winning payload). Retries past `payload_frozen_at + 23 hours` (inside Resend's 24h window) transition to `status = 'unknown'` rather than risking duplicate sends. Cron scrubs `rendered_payload = NULL` on sent rows after 25 hours while retaining lightweight dedupe skeleton rows.
- **Deterministic reminder batch retry (M1 #3, M3 #3):** Added `batch_key text` and `batch_position integer` to `reminder_sends` so reclaimed reminder batches preserve identical chunk membership, order, and `Idempotency-Key` across retries.
- **Built-in Postgres `sha256` for audit hash (M1 #4, M3 #7):** Replaced `pgcrypto`'s `digest()` (which lives in `extensions` on Supabase, outside `pg_catalog, public`) with built-in `encode(pg_catalog.sha256(convert_to(jsonb_build_object('subject', p_subject_template, 'body', p_body_template)::text, 'UTF8')), 'hex')`.
- **Same-day multi-shift `attended` precedence & unsent exit path (M1 #5/#7, M3 #4):** `claim_due_followups` defers `no_show` claims while the volunteer still has any unresolved shift on the same `(org_id, person_id, event_id, shift_local_date)`, and lets `attended` (`post_shift_thanks`) win on mixed days. Unsent (`payload_frozen_at IS NULL`) rows whose RSVP returns to `confirmed` or whose shift/event is cancelled/unpublished are deleted cleanly.
- **Rate limits, cron budget & stale digest cleanup (M1 #6/#8, M3 #5/#8/minors):** Increased individual send throttle to `150ms` (under Resend's 10 req/s default team limit), honored `Retry-After` on `429` without consuming an attempt, capped follow-ups at `25`/run with a 15s per-phase soft time budget, added prior-week stale cleanup in `claim_due_weekly_digests`, specified `404` on `GET /email-settings` if settings row is missing, documented `status = 'sent'` update before `notification_log` insert, and clarified mid-week opt-in behavior and `confirm_resend` default copy in UI helper text.

---

## 1. Goals & Non-Goals

### Goals
1. **Editable Per-Org Engagement Templates (`org_email_templates`):** Sparse overrides over AllPolitics' built-in defaults for the **5 volunteer engagement kinds** (`confirm`, `reminder_24h`, `reminder_2h`, `post_shift_thanks`, `missed_shift_reengage`), ready for Batch C email variant experiments.
2. **Strict Rendering Safety (`src/lib/email/template-renderer.ts`):** Per-kind `{{token}}` allowlists validated on save (`422` on unknown/malformed tokens), 100% HTML-escaped plain-text paragraphs (zero raw HTML/XSS, single-line header-safe subjects), and non-removable system blocks (`.ics` invites, shift details, `Manage RSVP` button, RFC 8058 `List-Unsubscribe` headers + footers).
3. **Automated Post-Shift Follow-Ups (`followup_sends` + `claim_due_followups`):** Opt-in per org (default `false`); emails volunteers `1h`–`72h` after shift end (with a `30m` `rsvps.updated_at` check-in typo buffer), deduplicated at most once per `(org_id, person_id, event_id, shift_local_date)` with `attended` winning on mixed days, sent individually with atomically frozen verbatim Resend payloads and `followup-${row.id}` idempotency keys.
4. **Automated Weekly Coordinator Digest (`weekly_digest_sends` + `claim_due_weekly_digests` + `get_weekly_digest_stats`):** Opt-in per org (default `false`); sends once per ISO week after Monday 8:00 AM (`orgs.timezone`) to `org_private_settings.contact_email` with Batch A Win Plan pacing (via `get_win_plan_aggregates(p_org_id, NULL)`), last-7-days Field Log totals, upcoming 7-day shifts/RSVPs, underfilled shifts, captain candidate count (zero volunteer PII), scanner-safe RFC 8058 one-click digest unsubscribe, and automatic post-election cutoff (`election_date + 7 days`).
5. **Preserve 100% of V0.1 & Batch A Security Invariants:** Zero client-side writes, `SELECT`-only RLS for `authenticated` on dashboard tables, zero `anon`/`authenticated` access to server-only queue tables, explicit `aal2` enforcement for `admin` and `platform_admin` in both routes and RLS, SQL-derived org-local time, and `audit_log` coverage.

### Non-Goals & Forward Compatibility
- **Batch C (Experiments) is NOT shipped here:** `org_email_templates` (`UNIQUE (org_id, template_key)`) is each org's baseline/control template; Batch C will later add a `template_variants` table that overrides the baseline only for assigned participants.
- **6 transactional logistics kinds remain V0.1 defaults:** `confirm_resend`, `rsvp_changed`, `rsvp_cancelled`, `shift_changed`, `shift_cancelled`, `event_cancelled` are not user-editable and cannot be disabled.
- **No custom digest day/hour pickers or separate `digest_email`:** Fixed Monday 8:00 AM org-local sent to `org_private_settings.contact_email`.
- **No custom HTML/CSS builder or separate Vercel Cron slot:** Plain-text paragraphs + safe `{{tokens}}`; piggybacks on existing 15-minute `POST /api/cron/reminders`.

---

## 2. Existing Baseline (Verified V0.1 + Batch A at `217bb04`)

- **Verified V0.1 RLS helpers (`20261221000003_stage1_views_rls_grants.sql`):**
  - `private.is_platform_admin()` returns `true` iff `auth.uid() IS NOT NULL AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2' AND EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = auth.uid())`.
  - `private.user_org_role(p_org_id uuid)` returns `'admin'` only when `m.role = 'admin' AND coalesce(auth.jwt() ->> 'aal', '') = 'aal2'`; returns `'organizer'` when `m.role = 'organizer'`; returns `NULL` for an `aal1` admin.
- **Verified `org_private_settings` RLS:** `SELECT` granted to `authenticated` for `platform_admin (aal2)`, `admin (aal2)`, and `organizer` (includes `contact_email`, which is also the public volunteer `Reply-To`).
- **Verified Batch A RPC reused (`20261227000001_batch_a_win_plan_and_field_log.sql`):**
  - `public.get_win_plan_aggregates(p_org_id uuid, p_actor_user_id uuid)` — when called with `p_actor_user_id => NULL`, `v_can_see_captain_names` is `false` and it returns `{ today_date, totals, calibration_totals, rolling_14d, underfilled_shifts, captain_candidate_count, captain_candidates: [] }`.
- **Verified `notification_log` constraint (`20261221000001_stage1_schema_and_indexes.sql`):** `notification_log_kind_check` currently allows 9 kinds: `'confirm'`, `'confirm_resend'`, `'rsvp_changed'`, `'rsvp_cancelled'`, `'shift_changed'`, `'shift_cancelled'`, `'event_cancelled'`, `'24h'`, `'2h'`.
- **Existing email/token modules reused:** `src/lib/tokens.ts` (`deriveRawToken`), `src/lib/email/resend.ts`, `src/lib/email/templates.ts`, `src/lib/email/outbox.ts`, `src/lib/email/reminders.ts`, `src/app/api/cron/reminders/route.ts`, `src/app/unsubscribe/[token]/...`.

---

## 3. Database Schema (Strictly Additive Migration)

**Migration file:** `supabase/migrations/20261228000001_batch_d_email_templates_and_followups.sql`

### 3.1 `public.org_email_templates` (Dashboard Table — Sparse Overrides)

```sql
CREATE TABLE public.org_email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  template_key text NOT NULL CHECK (
    template_key IN (
      'confirm',
      'reminder_24h',
      'reminder_2h',
      'post_shift_thanks',
      'missed_shift_reengage'
    )
  ),
  subject_template text NOT NULL
    CHECK (
      length(trim(subject_template)) BETWEEN 1 AND 160
      AND subject_template !~ E'[\\r\\n]'
    ),
  body_template text NOT NULL
    CHECK (length(trim(body_template)) BETWEEN 1 AND 4000),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, template_key)
);

CREATE TRIGGER trg_org_email_templates_updated_at
  BEFORE UPDATE ON public.org_email_templates
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();
```

### 3.2 `public.org_private_settings` (Additive Automation Columns — Default OFF)

```sql
ALTER TABLE public.org_private_settings
  ADD COLUMN post_shift_followups_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN weekly_digest_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN digest_unsubscribe_key_version smallint NOT NULL DEFAULT 1;
```

### 3.3 `public.followup_sends` (Server-Only Queue & Same-Day Deduplication)

Deduplicates at most **one** post-shift follow-up per `(org_id, person_id, event_id, shift_local_date, channel)` (where `shift_local_date = (s.starts_at AT TIME ZONE o.timezone)::date`, SMS-ready via `channel`) and freezes the complete Resend request payload atomically on first attempt.

```sql
CREATE TABLE public.followup_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  rsvp_id uuid NOT NULL,
  person_id uuid NOT NULL,
  event_id uuid NOT NULL,
  shift_local_date date NOT NULL,
  channel text NOT NULL DEFAULT 'email' CHECK (channel IN ('email')),
  kind text NOT NULL CHECK (kind IN ('post_shift_thanks', 'missed_shift_reengage')),
  status text NOT NULL DEFAULT 'claimed' CHECK (
    status IN ('claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 1,
  claim_expires_at timestamptz NOT NULL,
  rendered_payload jsonb,
  payload_frozen_at timestamptz,
  provider_message_id text,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY (rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  UNIQUE (org_id, person_id, event_id, shift_local_date, channel)
);

CREATE INDEX followup_sends_reclaim_idx
  ON public.followup_sends (status, claim_expires_at, claimed_at)
  WHERE status IN ('claimed', 'failed');
```

### 3.4 `public.weekly_digest_sends` (Server-Only Queue & ISO-Week Deduplication)

```sql
CREATE TABLE public.weekly_digest_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  iso_week text NOT NULL CHECK (iso_week ~ '^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$'),
  status text NOT NULL DEFAULT 'claimed' CHECK (
    status IN ('claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 1,
  claim_expires_at timestamptz NOT NULL,
  rendered_payload jsonb,
  payload_frozen_at timestamptz,
  provider_message_id text,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (org_id, iso_week)
);

CREATE INDEX weekly_digest_sends_reclaim_idx
  ON public.weekly_digest_sends (status, claim_expires_at, claimed_at)
  WHERE status IN ('claimed', 'failed');
```

### 3.5 Frozen Payload & Batch-Stability Columns on Existing Queues + `notification_log` Constraint & Indexes

```sql
-- Complete verbatim Resend request freeze (from, to, subject, html, text, reply_to, headers, attachments)
-- so template edits, org renames, or .ics DTSTAMP changes mid-retry never break Resend's 24h idempotency check.
ALTER TABLE public.email_outbox
  ADD COLUMN rendered_payload jsonb,
  ADD COLUMN payload_frozen_at timestamptz;

ALTER TABLE public.reminder_sends
  ADD COLUMN rendered_payload jsonb,
  ADD COLUMN payload_frozen_at timestamptz,
  ADD COLUMN batch_key text,
  ADD COLUMN batch_position integer;

CREATE INDEX reminder_sends_batch_key_idx
  ON public.reminder_sends (batch_key, batch_position)
  WHERE batch_key IS NOT NULL;

-- Drop WITHOUT IF EXISTS so any constraint-name mismatch fails the migration loudly.
ALTER TABLE public.notification_log
  DROP CONSTRAINT notification_log_kind_check;

ALTER TABLE public.notification_log
  ADD CONSTRAINT notification_log_kind_check CHECK (
    kind IN (
      'confirm',
      'confirm_resend',
      'rsvp_changed',
      'rsvp_cancelled',
      'shift_changed',
      'shift_cancelled',
      'event_cancelled',
      '24h',
      '2h',
      'post_shift_thanks',
      'missed_shift_reengage',
      'weekly_digest'
    )
  );

CREATE INDEX shifts_active_ends_idx
  ON public.shifts (ends_at)
  WHERE status = 'active';
```

### 3.6 Queue Retention & PII Scrubbing Policy
- **Skeleton rows retained indefinitely:** `followup_sends` and `weekly_digest_sends` rows are kept (cascading on `orgs`/`rsvps` delete) to preserve durable at-most-once deduplication.
- **25-hour PII payload scrub:** A `prune_expired_email_payloads()` RPC (called alongside `prune_expired_rate_limits()` in cron) sets `rendered_payload = NULL` on `email_outbox`, `reminder_sends`, `followup_sends`, and `weekly_digest_sends` where `status = 'sent' AND sent_at <= now() - interval '25 hours'` (safely past Resend's 24h idempotency window), removing stored names, emails, and join URLs while keeping dedupe keys intact.
- **`last_error` scrubbing:** Always sanitized via `scrubPiiString(...).slice(0, 500)` before writing.

---

## 4. Security, RLS, Grants & RPC Matrix

### 4.1 RLS & Grants

```sql
ALTER TABLE public.org_email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.followup_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weekly_digest_sends ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON
  public.org_email_templates,
  public.followup_sends,
  public.weekly_digest_sends
FROM PUBLIC, anon, authenticated;

GRANT ALL ON
  public.org_email_templates,
  public.followup_sends,
  public.weekly_digest_sends
TO service_role;

GRANT SELECT ON public.org_email_templates TO authenticated;

-- Both private.is_platform_admin() and private.user_org_role(org_id) enforce
-- auth.jwt() ->> 'aal' = 'aal2' for platform_admin and org admin while allowing organizer at aal1.
CREATE POLICY org_email_templates_select_authenticated
  ON public.org_email_templates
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
| Read `org_email_templates` (DB + `GET`) | ❌ | ✅ | ❌ (RLS + route) | ✅ | ❌ (RLS + route) | ✅ | ✅ (read-only) |
| Save / reset `org_email_templates` (`PUT`/`DELETE`) | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ *(onboarding)* | ❌ (`403`) |
| Preview rendered template (`POST /preview`) | ❌ | ✅ | ❌ | ✅ | ❌ | ✅ | ✅ (read-only) |
| Read email settings (`GET /email-settings`, incl. `contact_email` & suppression status) | ❌ | ✅ *(matches V0.1 `org_private_settings` RLS)* | ❌ | ✅ | ❌ | ✅ | ✅ (read-only) |
| Update email settings (`PUT /email-settings`) | ❌ | ❌ | ❌ | ✅ | ❌ | ✅ *(onboarding)* | ❌ (`403`) |
| Digest unsubscribe `GET` (confirmation page only) | ✅ *(signed token)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ *(read-only)* |
| Digest unsubscribe `POST` (one-click opt-out) | ✅ *(signed token)* | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ *(idempotent)* |
| Read `followup_sends` / `weekly_digest_sends` | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ (`service_role` only) |
| Cron follow-ups & weekly digest delivery | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ (skipped in SQL & Node) |

### 4.3 `SECURITY DEFINER` RPCs (Service-Role Executed)

Every RPC uses `SET search_path = pg_catalog, public`, revokes from `PUBLIC, anon, authenticated`, and grants `EXECUTE` exclusively to `service_role`.

1. **`public.upsert_org_email_template(p_org_id uuid, p_actor_user_id uuid, p_template_key text, p_subject_template text, p_body_template text)`**
   - Verifies actor in SQL: `memberships.role = 'admin'` for `p_org_id` (`'admin'`) OR `EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_actor_user_id)` (`'platform_admin'`).
   - Verifies org exists and `status = 'active'` (`check_violation` → `403` if suspended).
   - Upserts on `(org_id, template_key)` with `updated_by = p_actor_user_id`.
   - Computes audit hash using built-in `pg_catalog.sha256` (zero `pgcrypto` dependency): `encode(sha256(convert_to(jsonb_build_object('subject', p_subject_template, 'body', p_body_template)::text, 'UTF8')), 'hex')`.
   - Writes `audit_log` (`action = 'email_template.updated'`, `target_type = 'org_email_templates'`, `target_id = row.id`, `metadata: { template_key, actor_role, content_sha256 }`).
   - Returns the upserted `public.org_email_templates` row.

2. **`public.reset_org_email_template(p_org_id uuid, p_actor_user_id uuid, p_template_key text)`**
   - Same SQL actor + active-org check; deletes matching `(org_id, template_key)` row; writes `audit_log` (`action = 'email_template.reset'`, `metadata: { template_key, actor_role }`) if deleted; returns `jsonb`: `{ "reset": boolean }`.

3. **`public.update_org_email_settings(p_org_id uuid, p_actor_user_id uuid, p_post_shift_followups_enabled boolean, p_weekly_digest_enabled boolean)`**
   - Same SQL actor + active-org check.
   - Updates `public.org_private_settings` (`post_shift_followups_enabled`, `weekly_digest_enabled`, `updated_at = now()`) **preserving `contact_email` and `digest_unsubscribe_key_version`**.
   - If `NOT FOUND`, raises `no_data_found` (`404`).
   - Writes `audit_log` (`action = 'org_email_settings.updated'`, `target_type = 'org_private_settings'`, `target_id = p_org_id`, `metadata: { actor_role, post_shift_followups_enabled, weekly_digest_enabled }`).
   - Returns updated `public.org_private_settings` row.

4. **`public.disable_org_weekly_digest_by_unsubscribe(p_org_id uuid)`**
   - Called ONLY by `POST /unsubscribe/digest/[token]` after constant-time HMAC verification.
   - Sets `weekly_digest_enabled = false, updated_at = now()` on `org_private_settings` (idempotent; works even if org is suspended; writes `audit_log` with `actor_user_id = NULL`, `action = 'org_email_settings.digest_unsubscribed'`).

5. **`public.prune_expired_email_payloads()`**
   - Clears `rendered_payload = NULL` on `email_outbox`, `reminder_sends`, `followup_sends`, and `weekly_digest_sends` where `status = 'sent' AND sent_at <= now() - interval '25 hours'`. Returns total scrubbed row count.

6. **`public.claim_due_followups(p_batch_size integer DEFAULT 25)`**
   - **Exact return shape:** `RETURNS TABLE (id uuid, org_id uuid, rsvp_id uuid, person_id uuid, event_id uuid, shift_local_date date, kind text, attempt_count smallint, claim_expires_at timestamptz, rendered_payload jsonb, payload_frozen_at timestamptz)`
   - Bounds `v_limit := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100))`, `v_now := now()`, 5-minute lease, `attempt_count < 3`, `FOR UPDATE OF fs SKIP LOCKED`.
   - **Window & Check-In Typo Buffer:** `s.ends_at <= v_now - interval '1 hour' AND s.ends_at >= v_now - interval '72 hours' AND r.updated_at <= v_now - interval '30 minutes'`.
   - **Same-Day Multi-Shift Resolution (`attended` wins):**
     - A `no_show` RSVP is NOT eligible while the same `(org_id, person_id, event_id, shift_local_date)` has any other non-cancelled RSVP that is still unresolved (`r2.status = 'confirmed'`, OR `s2.ends_at > v_now - interval '1 hour'`, OR `r2.updated_at > v_now - interval '30 minutes'`) OR already marked `attended`.
     - Therefore, if a volunteer misses a morning shift and attends an afternoon shift on the same event day, only the `attended` (`post_shift_thanks`) row is claimed.
   - **Phase 1 (Stale Cleanup + Reclaim):**
     - **Unsent exit path:** deletes expired/failed rows where `payload_frozen_at IS NULL` AND (`r.status = 'confirmed'` OR `s.status <> 'active'` OR `e.status <> 'published'`).
     - **Terminal stale cleanup:** marks expired/failed rows terminally `status = 'failed', attempt_count = 3, last_error = 'ineligible_at_reclaim'` if `r.status = 'cancelled'`, `p.reminders_opt_out = true`, globally suppressed, or `s.ends_at < v_now - interval '72 hours'`.
     - **24h idempotency expiry:** marks expired/failed rows `status = 'unknown', last_error = 'idempotency_window_expired'` if `payload_frozen_at IS NOT NULL AND payload_frozen_at < v_now - interval '23 hours'`.
     - **Reclaim:** claims remaining eligible `failed` / expired `claimed` rows (`attempt_count < 3`) ordered by `fs.claimed_at ASC, fs.id ASC`. If `payload_frozen_at IS NULL` (never submitted to Resend), updates `fs.kind` to match current `r.status`.
   - **Phase 2 (Fresh Insert):**
     - Excludes existing `(org_id, person_id, event_id, shift_local_date, channel = 'email')` via `NOT EXISTS` **before** `LIMIT v_remaining`.
     - Orders by **`s.ends_at ASC, r.id ASC`** (oldest shifts approaching the 72h cutoff first).
     - `INSERT ... ON CONFLICT (org_id, person_id, event_id, shift_local_date, channel) DO NOTHING RETURNING ...`.

7. **`public.claim_due_weekly_digests(p_batch_size integer DEFAULT 25)`**
   - **Exact return shape:** `RETURNS TABLE (id uuid, org_id uuid, iso_week text, attempt_count smallint, claim_expires_at timestamptz, rendered_payload jsonb, payload_frozen_at timestamptz)`
   - Bounds `v_limit := GREATEST(1, LEAST(COALESCE(p_batch_size, 25), 100))`, `v_now := now()`, 5-minute lease, `attempt_count < 3`, `FOR UPDATE OF wds SKIP LOCKED`.
   - **SQL-derived org-local schedule & post-election cutoff:**
     - `v_local_ts := v_now AT TIME ZONE o.timezone`; `v_today := v_local_ts::date`; `v_iso_week := to_char(v_local_ts, 'IYYY-"W"IW')`.
     - Due iff: `o.status = 'active'`, `ops.weekly_digest_enabled = true`, `length(trim(ops.contact_email)) > 0`, not globally suppressed, `(EXTRACT(ISODOW FROM v_local_ts)::smallint > 1 OR (EXTRACT(ISODOW FROM v_local_ts)::smallint = 1 AND EXTRACT(HOUR FROM v_local_ts)::smallint >= 8))`, AND `NOT EXISTS (SELECT 1 FROM public.win_plan_settings w WHERE w.org_id = o.id AND v_today > w.election_date + 7)`.
   - **Phase 1 (Stale Cleanup + Reclaim):**
     - Marks prior-week (`wds.iso_week <> v_iso_week`) `claimed`/`failed` rows terminally `status = 'failed', attempt_count = 3, last_error = 'iso_week_expired'`.
     - Marks frozen rows past `payload_frozen_at < v_now - interval '23 hours'` as `status = 'unknown', last_error = 'idempotency_window_expired'`.
     - Reclaims eligible current-week `failed`/expired rows (`attempt_count < 3`).
   - **Phase 2 (Fresh Insert):** excludes existing `(org_id, iso_week)` **before** `LIMIT v_remaining`, ordered by `o.created_at ASC, o.id ASC`, `INSERT ... ON CONFLICT (org_id, iso_week) DO NOTHING RETURNING ...`.

8. **`public.get_weekly_digest_stats(p_org_id uuid)`**
   - Calls `v_agg := public.get_win_plan_aggregates(p_org_id, NULL);` directly in SQL (single source of truth; zero volunteer names).
   - Derives `v_today := (v_agg ->> 'today_date')::date` and returns `{ aggregates: v_agg, win_plan_configured, win_plan_settings, last_7d_field_log, upcoming_7d }`.

---

## 5. Template Rendering, Safety & Token Engine

### 5.1 Editable Template Keys (5) & Allowed Tokens (`src/lib/email/template-renderer.ts`)

| `template_key` | Category | Allowed `{{tokens}}` | Non-Removable System Blocks |
|---|---|---|---|
| `confirm` | Transactional (Outbox) | `first_name`, `org_name`, `event_title`, `location` | Shift list, location/join link, `.ics` invite, `Manage RSVP` button |
| `reminder_24h` | Automated Reminder | `first_name`, `org_name`, `event_title`, `shift_time`, `location` | Shift window, location/join link, `Manage RSVP` button, RFC 8058 headers + unsubscribe footer |
| `reminder_2h` | Automated Reminder | `first_name`, `org_name`, `event_title`, `shift_time`, `location` | Shift window, location/join link, `Manage RSVP` button, RFC 8058 headers + unsubscribe footer |
| `post_shift_thanks` | Post-Shift Follow-Up | `first_name`, `org_name`, `event_title`, `shift_time`, `events_url` | `"See upcoming shifts"` CTA button (`events_url`), RFC 8058 headers + unsubscribe footer |
| `missed_shift_reengage` | Post-Shift Follow-Up | `first_name`, `org_name`, `event_title`, `shift_time`, `events_url` | `"Sign up for another shift"` CTA button (`events_url`), RFC 8058 headers + unsubscribe footer |

*(All other 6 outbox kinds remain on exact V0.1 defaults.)*

### 5.2 Safe Interpolation, Escaping & Digest Unsubscribe Token
1. **Token validation:** `/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g`; unknown tokens or unclosed `{{`/`}}` fail Zod validation (`422`) on save; unrecognized tokens render as `""` defensively at runtime.
2. **Subject & body safety:** Subject single-line (`1..160` chars, no `\r`/`\n`, capped at `160` post-interpolation); body plain text (`1..4000` chars), HTML version interpolates first, splits paragraphs on `/\n{2,}/`, applies `escapeHtml(...)` to every character, converts single `\n` to `<br/>`.
3. **Signed digest unsubscribe token (`buildDigestUnsubscribeUrl` / `verifyDigestUnsubscribeToken`):**
   - Format: `${orgId}.${keyVersion}.${mac}`, where `mac = deriveRawToken({ purpose: "digest_unsubscribe", keyVersion, rowId: orgId, secrets })`.
   - Verification parses `orgId` (strict UUID regex) and `keyVersion` (integer), looks up `secrets[String(keyVersion)]`, recomputes expected `mac`, and compares with `timingSafeEqual` (zero DB lookup required to verify signature; confirms org exists before disabling).
4. **Volunteer unsubscribe wording (`/unsubscribe/[token]`):** Updated to state that opting out stops **shift reminders and post-shift follow-up emails** (while preserving essential RSVP confirmations and cancellations).

---

## 6. Atomic Payload Freeze, Delivery & Cron Integration

### 6.1 Atomic First-Writer-Wins Payload Freeze (All 4 Queues)
Before calling Resend on any claimed row (`email_outbox`, `reminder_sends`, `followup_sends`, `weekly_digest_sends`):
1. If `row.payload_frozen_at !== null`:
   - If `Date.now() - Date.parse(row.payload_frozen_at) > 23 * 3600 * 1000`: mark `status = 'unknown', last_error = 'idempotency_window_expired'` and **do not send**.
   - Otherwise, send `row.rendered_payload` **verbatim** (including `from`, `to`, `subject`, `html`, `text`, `reply_to`, `headers`, and `attachments`).
2. If `row.payload_frozen_at === null`:
   - Build complete `ResendEmailInput` JSON.
   - Execute atomic conditional update: `UPDATE <table> SET rendered_payload = $payload, payload_frozen_at = now() WHERE id = $id AND payload_frozen_at IS NULL RETURNING rendered_payload, payload_frozen_at`.
   - If 0 rows returned (lost a concurrent-worker race), re-select `rendered_payload, payload_frozen_at` and send the winning worker's payload verbatim.
3. **Post-send ordering:** Always update the queue row to `status = 'sent', sent_at = now(), provider_message_id = ...` **before** inserting into `notification_log` so a transient log-insert failure can never leave a sent email looking retryable.
4. **Resend `429` handling:** On HTTP `429`, honor `Retry-After` (bounded within phase budget), release the claim (`status = 'failed', claim_expires_at = now()`), and **decrement `attempt_count`** (so rate limiting does not burn one of the 3 delivery attempts).

### 6.2 Outbox, Reminders, Follow-Ups & Weekly Digest Wiring
- **`src/lib/email/outbox.ts` (`drainOutboxBatch`):** Batches `org_email_templates` (`template_key = 'confirm'`) lookup by `orgIds` in **one** query (log + default fallback on error), applies atomic freeze to complete `ResendEmailInput` (including `.ics` attachments), and uses `150ms` throttle.
- **`src/lib/email/reminders.ts` (`processDueReminders`):** Batches `reminder_24h`/`reminder_2h` template lookup by `orgIds` (default fallback on error). Groups reclaimed rows that already have a `batch_key` by `batch_key` ordered by `batch_position ASC` (sending each reclaimed group verbatim under its stored `batch_key`), and assigns deterministic `batch_key` + `batch_position` to freshly claimed chunks before freezing and sending.
- **`src/lib/email/followups.ts` (`processDueFollowups`):** Claims up to `25` rows via `claim_due_followups(25)`, re-checks eligibility (transient pause/suspension before freeze deletes unsent row; terminal suppression/opt-out/cancelled marks `status = 'failed', attempt_count = 3`), atomically freezes complete `ResendEmailInput`, sends individually via `sendSingleEmail` with `Idempotency-Key: followup-${row.id}`, `150ms` throttle, and a **15-second soft phase budget** (releasing remaining unattempted rows cleanly if exceeded).
- **`src/lib/email/weekly-digest.ts` (`processDueWeeklyDigests`):** Claims up to `25` orgs via `claim_due_weekly_digests(25)`, calls `get_weekly_digest_stats(org_id)` + `computeWinPlanSummary(...)`, builds `${orgId}.${keyVersion}.${mac}` unsubscribe link, atomically freezes complete `ResendEmailInput`, sends via `sendSingleEmail` with `Idempotency-Key: weekly-digest-${row.id}`, RFC 8058 headers, `150ms` throttle, and 15s soft phase budget.

### 6.3 Cron Route (`src/app/api/cron/reminders/route.ts`)
Executes sequentially with each phase isolated in `try/catch` and returning `{ status: "ok" | "partial" | "failed", ...counts }`:
1. `prune_expired_rate_limits()` + `prune_expired_email_payloads()`
2. `drainOutboxBatch(25)`
3. `processDueReminders(200)`
4. `processDueFollowups(25)`
5. `processDueWeeklyDigests(25)`

Returns `200` with `{ ok: true, pruned_rate_limits, pruned_email_payloads, outbox, reminders, followups, weekly_digests }`.

---

## 7. Validation Schemas (`src/lib/validation/email-templates.ts`)

- `templateKeySchema`: enum of the 5 editable keys (`confirm`, `reminder_24h`, `reminder_2h`, `post_shift_thanks`, `missed_shift_reengage`).
- `upsertEmailTemplateSchema`: `subjectTemplate` (`1..160`, no `\r`/`\n`, allowlisted tokens), `bodyTemplate` (`1..4000`, allowlisted tokens, no unclosed `{{`/`}}`).
- `previewEmailTemplateSchema`: `{ templateKey, subjectTemplate, bodyTemplate }`.
- `updateEmailSettingsSchema`: `{ postShiftFollowupsEnabled: boolean, weeklyDigestEnabled: boolean }`.

---

## 8. API & Unsubscribe Routes

All org API routes live under `/api/orgs/[orgSlug]/...`, return `{ error }` JSON (`401`, `403`, `404`, `422`), and set `Cache-Control: no-store`.

| Method | Path | Auth | Behavior |
|---|---|---|---|
| `GET` | `/api/orgs/[orgSlug]/email-templates` | `organizer`, `admin` (`aal2`), `platform_admin` (`aal2`) | Returns all 5 editable templates merged with system defaults. |
| `PUT` | `/api/orgs/[orgSlug]/email-templates/[templateKey]` | `admin` (`aal2`), `platform_admin` (`aal2`), active org | Validates payload (`422` on unknown tokens), calls `upsert_org_email_template` RPC. |
| `DELETE` | `/api/orgs/[orgSlug]/email-templates/[templateKey]` | `admin` (`aal2`), `platform_admin` (`aal2`), active org | Calls `reset_org_email_template` RPC, returns restored default. |
| `POST` | `/api/orgs/[orgSlug]/email-templates/preview` | `organizer`, `admin` (`aal2`), `platform_admin` (`aal2`) | Returns `{ subject, html, text }` rendered with org's real metadata + sample event/shift. Zero writes. |
| `GET` | `/api/orgs/[orgSlug]/email-settings` | `organizer`, `admin` (`aal2`), `platform_admin` (`aal2`) | Returns `{ postShiftFollowupsEnabled, weeklyDigestEnabled, timezone, contactEmail, contactEmailSuppressed }` (`404` if `org_private_settings` row is missing). |
| `PUT` | `/api/orgs/[orgSlug]/email-settings` | `admin` (`aal2`), `platform_admin` (`aal2`), active org | Calls `update_org_email_settings` RPC (`404` if missing). |
| `GET` | `/unsubscribe/digest/[token]` | Public (signed token) | **Read-only (never mutates):** verifies `${orgId}.${keyVersion}.${mac}` and renders a confirmation page with a POST button. |
| `POST` | `/unsubscribe/digest/[token]` | Public (signed token) | Verifies token (RFC 8058 one-click or button submit) and calls `disable_org_weekly_digest_by_unsubscribe(orgId)`. |

---

## 9. UI Routes & Navigation (`/app/[orgSlug]/settings/emails`)

- Accessible from `/app/[orgSlug]/settings` via an **Emails** sub-tab; page guard permits `organizer` (read-only), `admin (aal2)`, and `platform_admin (aal2)`.
- **Automation Settings Card:**
  - **Post-Shift Follow-Ups** toggle (default OFF) — *"Sends thank-you emails to attended volunteers and re-engagement emails to no-shows 1–72 hours after a shift ends (at most once per volunteer per event day; enabling may send for shifts ended within the last 72 hours)."*
  - **Weekly Coordinator Digest** toggle (default OFF) — *"Sends every Monday at 8:00 AM (`org.timezone`) to `contact_email` and stops 7 days after Election Day (enabling mid-week sends this week's digest on the next scheduled run)."*
  - **Suppression Warning Banner:** Shown when `contactEmailSuppressed === true`.
- **Email Templates Workspace (5 templates):**
  - Left pane: 5 engagement templates with `Default` vs `Customized` badge, plus a note that RSVP resend (`confirm_resend`) and cancellation/change notices use standard system copy.
  - Right pane: Subject (`160` max), Body (`4000` max), clickable **Insert Variable** chips, non-removable system block list, **Save** / **Reset to Default**, and **Preview** inside `<iframe srcDoc={html} sandbox="" />` + Plain Text toggle.

---

## 10. Staged Implementation Order

1. **Stage D1 — Migration & Types:** Add `20261228000001_batch_d_email_templates_and_followups.sql` (3 new tables, `org_private_settings` columns defaulting `false`, `rendered_payload`/`payload_frozen_at` on `email_outbox` & `reminder_sends` plus `batch_key`/`batch_position` on `reminder_sends`, strict `DROP CONSTRAINT notification_log_kind_check`, indexes, RLS, grants, 8 `service_role` RPCs using built-in `sha256`). Run `npx supabase db reset --local` and `npm run db:types:check`.
2. **Stage D2 — Template Renderer, Validation & Existing Email Wiring:** Add `src/lib/email/template-renderer.ts` and `src/lib/validation/email-templates.ts`; update `templates.ts`, `outbox.ts` (batched `confirm` lookup + atomic complete-payload freeze + `150ms` throttle + `429` handling + fallback), `reminders.ts` (atomic freeze + deterministic `batch_key`/`batch_position` retry + fallback), and `/unsubscribe/[token]` wording. Snapshot-test all 9 V0.1 kinds before/after for byte-identical defaults.
3. **Stage D3 — Follow-Up, Weekly Digest, Digest Unsubscribe & Cron:** Add `src/lib/email/followups.ts`, `src/lib/email/weekly-digest.ts`, `buildDigestUnsubscribeUrl`/`verifyDigestUnsubscribeToken`, and scanner-safe `GET`/`POST /unsubscribe/digest/[token]`; wire both processors + `prune_expired_email_payloads()` into `POST /api/cron/reminders` with isolated `try/catch`, per-phase status, and 15s phase budgets.
4. **Stage D4 — API Routes & Emails Settings UI:** Implement the 6 org API routes plus `/app/[orgSlug]/settings/emails` (with suppression banner, variable chips, Reset-to-Default, and sandboxed `<iframe sandbox="">` preview).
5. **Stage D5 — Acceptance & Verification:** Run `npm run db:types:check && npm run typecheck && npm run lint && npm run build && npm run test`, verify mobile & desktop UI locally against `maple-valley-neighbors`, and confirm zero regressions across V0.1 and Batch A.

---

## 11. Acceptance Criteria & Tests

- [ ] **Schema, Built-in `sha256` & Server-Only Isolation:** `notification_log_kind_check` replacement succeeds without `IF EXISTS` and preserves all 9 existing kinds; `upsert_org_email_template` computes `content_sha256` with `pg_catalog.sha256` (no `pgcrypto` error); `org_email_templates`, `followup_sends`, and `weekly_digest_sends` enforce RLS; `anon` has 0 privileges; `authenticated` has `SELECT`-only on `org_email_templates` and 0 privileges on queue tables; all 8 RPCs are `service_role`-only.
- [ ] **Direct DB RLS Matrix (`aal1` vs `aal2`):** Direct authenticated queries on `org_email_templates` confirm: `organizer` permitted; `admin (aal1)` denied; `admin (aal2)` permitted; `platform_admin (aal1)` denied; `platform_admin (aal2)` permitted; cross-org reads return 0 rows.
- [ ] **V0.1 Byte-Identical Regression Snapshot:** All 9 existing V0.1 email kinds (in-person + virtual variants) render byte-identical subject/HTML/text when no org override exists.
- [ ] **Template Validation, XSS & Non-Removable Blocks:** Unknown tokens, unclosed `{{`, subject newlines, and oversized inputs return `422`; HTML tags are 100% escaped; custom templates preserve `.ics`/`Manage RSVP`/RFC 8058 headers & footers; template-lookup error logs and falls back to default.
- [ ] **Atomic Complete-Payload Freeze, 24h Cutoff, PII Scrub & Batch Stability:**
  - Retry after an org rename, template edit, or Field Log update sends the **byte-identical frozen Resend request** (including `from`, `to`, `headers`, and `.ics` attachments) under the same `Idempotency-Key`.
  - Concurrent freeze race obeys first-writer-wins; retries past `payload_frozen_at + 23h` mark `status = 'unknown'` instead of resending; `prune_expired_email_payloads()` clears `rendered_payload` on sent rows after 25h while keeping dedupe rows intact.
  - Reclaimed reminder batches preserve identical member set, order, and `batch_key`.
  - `429` honors `Retry-After` without burning an attempt.
- [ ] **Post-Shift Follow-Up Window, Grace Buffer & Mixed-Day Dedupe:**
  - Defaults OFF (`false`); shifts ended `< 1h`, `> 72h`, or `rsvps.updated_at < 30m` not claimed.
  - Mixed morning `no_show` + afternoon `attended` on the same `(org, person, event, shift_local_date)` produces **one** `post_shift_thanks` (never "We missed you").
  - Unsent row whose RSVP returns to `confirmed` or whose shift/event is cancelled/unpublished is deleted cleanly; status flip before freeze updates `kind`; status flip after `sent` never sends a second email.
- [ ] **Weekly Digest Schedule, Equivalence, Scanner-Safe Unsubscribe & Cutoff:**
  - Defaults OFF (`false`); sends once per ISO week once local time passes Monday 8:00 AM; stale prior-week rows marked terminally failed; stops once `today > election_date + 7`.
  - Digest Win Plan numbers match Batch A dashboard for the same org/date (via `get_win_plan_aggregates(p_org_id, NULL)`) with **zero** volunteer PII.
  - `GET /unsubscribe/digest/[token]` leaves `weekly_digest_enabled = true`; `POST /unsubscribe/digest/[token]` disables ONLY that org's digest without affecting other orgs, `people.reminders_opt_out`, or transactional mail.
  - Suppressed `contact_email` skips send and surfaces warning in `GET /email-settings` + UI.
- [ ] **Settings Guard & Cron Isolation:** `GET` and `PUT /email-settings` return `404` if settings row is missing; `PUT` preserves `contact_email`; `POST /api/cron/reminders` reports per-phase status (`ok`/`partial`/`failed`) and completes outbox + reminders even if follow-ups or digests throw.
