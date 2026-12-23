# Batch C3a Build Spec — CSV People Import, Admin Dedupe/Merge, Broadcast Email & `/me` Supporter Self-Service

- **Status:** v1.1 (Hardened via Blind Model Council Round 5 — Ready to Freeze)
- **Target Branch / Baseline:** Built on `main` after `taro-brand-kit` merges (current `main` = `abc0562`, 13 migrations, 33 public tables, 63 `SECURITY DEFINER` RPCs, 58 test files / 185 tests)
- **Next Migration:** `supabase/migrations/20270101000001_batch_c3a_import_dedupe_broadcast_self_service.sql`
- **North Star Alignment:** Every campaign has two objectives—get votes and raise money to build capacity for getting votes. Batch C3a turns Taro's Supporter CRM (C1/C1.5) and Relationship Calling Engine (C2) into an operational daily driver: campaigns can onboard existing supporter/donor spreadsheets cleanly, merge duplicate records without losing history or wiping opt-outs, email targeted saved segments or event attendees safely with RFC 8058 compliance, and let supporters keep their own profile and upcoming shifts up to date on `/me`.

---

## 1. Scope & Non-Goals

### In Scope (4 Pillars)
1. **CSV People Import (`people_imports`):**
   - Organizer/admin CSV upload with client-side header preview, column-mapping UI, and advisory dry-run preview before commit.
   - **Email required on every row** (matching `public.people.email NOT NULL CHECK (email = lower(email))`; phone-only voter records belong in Batch B's separate voter universe).
   - Duplicate detection across `email`, `(system, external_id)` (`van`, `actblue`, `action_network`, `ngp`), and unique E.164 `phone` — with **explicit `identity_conflict` rejection** when two identifiers on one row point to different existing people, and **zero phone-matching when both existing and incoming rows have different emails**.
   - Client-generated `idempotency_key` (`UNIQUE (org_id, idempotency_key)`) so retries/double-submits never duplicate notes or corrupt counts.
   - Conflict modes: `merge_fill_blanks` (organizer/admin), `skip_existing` (organizer/admin), and `merge_overwrite_profile` (**`admin (aal2)` only**).
   - **One-way opt-out enforcement across ALL modes (including `skip_existing`):** incoming `do_not_contact = true`, `do_not_call = true`, `reminders_opt_out = true`, or `broadcast_opt_out = true` are always applied with their required `_at` timestamps; falsy/blank values never clear existing opt-outs.
   - Financial external-ID gate enforced **inside SQL**: `actblue` and `ngp` rows require `private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal)`.
   - Per-row PL/pgSQL `BEGIN ... EXCEPTION` savepoint isolation so one bad row never rolls back valid rows; `people_imports.row_errors` uses a closed enum of fixed error codes (never `SQLERRM`, never raw cell values; capped at 100 entries in SQL).
2. **Admin Dedupe & Atomic Person Merge (`merge_supporter_people`):**
   - `admin (aal2)`-only duplicate candidate finder (exact normalized phone or same normalized `(first_name, last_name)` across different emails) plus manual two-person merge by ID.
   - Atomic `SECURITY DEFINER` RPC `merge_supporter_people(p_org_id, p_actor_user_id, p_actor_aal, p_primary_person_id, p_secondary_person_id, p_field_overrides)` that verifies `admin (aal2)` in SQL, follows the **global lock hierarchy**, handles **all 15 FKs referencing `public.people`** (14 existing + new `broadcast_sends`), preserves the secondary's old unsubscribe & referral links via org-scoped alias tables, enforces conservative OR-merge on all opt-out/DNC flags (with `_at` timestamps), guards active call leases and portal email mismatches, records a PII-free `audit_log` entry, and deletes the secondary row before applying adopted unique fields to primary.
3. **Broadcast Email (`broadcast_emails`, `broadcast_sends`):**
   - Compose, preview, test-send, and queue one-off broadcast emails to either (a) a C1.5 `saved_segments` audience (evaluated via `private.segment_matching_people(..., p_include_dnc => false)`), or (b) attendees of a published event (`confirmed`, `attended`, or `all_active` = `confirmed` + `attended` — matching `rsvps.status`).
   - **Dedicated `people.broadcast_opt_out` + `broadcast_opt_out_at`** column so one-click broadcast unsubscribe does not kill transactional event reminders, and toggling reminders on in `/me` never silently re-subscribes someone to broadcasts.
   - `requires_financial_access` derived strictly in SQL from `saved_segments`; financial access checked in SQL on list, detail, live estimate, patch, delete, test-send, and queue/send. Queue/send/cancel are strictly `admin (aal2)`.
   - Stale-draft guard (`p_expected_updated_at`, `p_expected_segment_hash`) on send; recipient count checked (`1..5000`) **before** inserting `broadcast_sends`.
   - RFC 8058 one-click unsubscribe using the **raw derived HMAC token** (via `src/lib/tokens.ts`, never `unsubscribe_token_hash`), plus optional org `mailing_address` and `paid_for_by` disclosure fields on `org_private_settings`.
   - Cron Phase 4 drain reuses Stage 5 / Batch D guarantees: 5-minute stale-`processing` lease reclaim, parent `status IN ('queued', 'sending')` re-check at claim AND immediately pre-send, 23h idempotency cutoff (`unknown`), 25h PII scrub, `150ms` inter-send throttle, 15s phase budget, per-org cap (50/run) for multi-tenant fairness, and idempotent Resend webhook bounce/complaint attribution via `bounced_at` / `complained_at` columns.
4. **Supporter Self-Service (`/me`):**
   - Audited, server-only `SECURITY DEFINER` RPCs (`update_supporter_profile_from_portal`, `cancel_supporter_rsvp_from_portal`, `reschedule_supporter_rsvp_from_portal`) that derive `person_id` from `(p_org_id, p_actor_user_id)` via `person_accounts` **inside SQL**.
   - Strict Zod `.strict()` + SQL allowlist matching C1.5 exact types: `first_name`, `last_name`, `phone` (resets `bad_phone = false` ONLY when normalized E.164 phone actually changes), `preferred_language`, `availability` (`text[]`, max 14), `interests` (`text[]`, max 20), `preferred_contact_method` (`'email' | 'phone' | 'sms' | 'any' | null`), `reminders_opt_out`, and `broadcast_opt_out`.
   - Self-service cancel & reschedule of upcoming `confirmed` RSVPs with full in-RPC revalidation (org active, event published, shift active & upcoming, RSVP still `confirmed` under lock, capacity check) and ICS `CANCEL` + `REQUEST` emails via `email_outbox`.

### Explicit Non-Goals (Deferred to Later Batches)
- No nullable `people.email` (phone-only voter records live in Batch B's separate voter universe).
- No background worker queue outside the existing cron drain (imports are synchronous up to 2,000 rows; broadcasts drain across cron runs with clear ETA shown in UI).
- No waitlist auto-promotion on `/me` cancel yet (Batch C3b adds shift waitlists and hooks into the same cancel path).
- No supporter-editable login `email` on `/me` (requires verified re-auth flow; deferred).

---

## 2. Global Lock Hierarchy & Permission Matrix

### 2.1 Global Lock Ordering (Deadlock Prevention)
Every Batch C3a RPC that locks multiple tables MUST acquire `FOR UPDATE` locks strictly in this order (matching Stage 4 RSVP/check-in and Batch C2 calling):
1. `public.shifts` (`ORDER BY id ASC`)
2. `public.people` (`ORDER BY id ASC`)
3. `public.call_queue_items` (`ORDER BY id ASC`)
4. `public.rsvps` (`ORDER BY id ASC`)
5. Child tables (`person_accounts`, `person_external_ids`, `followup_sends`, `broadcast_sends`, etc.)

Application routes calling `merge_supporter_people` or `import_people_batch` retry Postgres `40P01` (deadlock) / `40001` (serialization failure) up to 2 times with jittered backoff before returning `409`.

### 2.2 Role, MFA & Permission Matrix

| Capability | `admin` (`aal2`) | `organizer` (`aal1`, `can_call_time = false`) | `organizer` (`aal2`, `can_call_time = true`) | `supporter` (`/me`) |
|---|---|---|---|---|
| CSV Import (`merge_fill_blanks` / `skip_existing`, `van`/`action_network`) | Allow | Allow | Allow | Deny (`403`) |
| CSV Import (`actblue` / `ngp` external IDs) | Allow | Deny (`403`) | Allow | Deny (`403`) |
| CSV Import (`merge_overwrite_profile`) | Allow | Deny (`403`) | Deny (`403`) | Deny (`403`) |
| View `people_imports` history | Allow | Allow (own org) | Allow (own org) | Deny (`403`) |
| View duplicate candidates & run `merge_supporter_people` | Allow | Deny (`403`) | Deny (`403`) | Deny (`403`) |
| Broadcast draft CRUD, estimate & self test-send (non-financial) | Allow | Allow | Allow | Deny (`403`) |
| Broadcast draft CRUD, estimate & self test-send (`requires_financial_access`) | Allow | Deny (`403`) | Allow | Deny (`403`) |
| Broadcast queue / send / cancel | Allow | Deny (`403`) | Deny (`403`) | Deny (`403`) |
| `/me` profile PATCH & upcoming RSVP cancel/reschedule | N/A | N/A | N/A | Allow (own `person_id` via `person_accounts`) |

---

## 3. Database Schema & Migration

File: `supabase/migrations/20270101000001_batch_c3a_import_dedupe_broadcast_self_service.sql`

All new tables live in `public`, have `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, revoke `PUBLIC, anon, authenticated` write privileges (and revoke all direct `authenticated` SELECT where server-only), grant `ALL` to `service_role`, and use composite `(id, org_id)` foreign keys. All `SECURITY DEFINER` RPCs set `SET search_path = pg_catalog, public` and grant `EXECUTE` strictly to `service_role`.

### 3.1 Additions to Existing Tables
```sql
-- Dedicated broadcast consent flag on public.people (separate from transactional reminders_opt_out)
ALTER TABLE public.people
  ADD COLUMN broadcast_opt_out boolean NOT NULL DEFAULT false,
  ADD COLUMN broadcast_opt_out_at timestamptz,
  ADD CONSTRAINT people_broadcast_opt_out_ts_check CHECK (
    (broadcast_opt_out = false AND broadcast_opt_out_at IS NULL)
    OR (broadcast_opt_out = true AND broadcast_opt_out_at IS NOT NULL)
  );

-- Optional campaign disclosure fields for broadcast footers
ALTER TABLE public.org_private_settings
  ADD COLUMN mailing_address text CHECK (mailing_address IS NULL OR char_length(trim(mailing_address)) <= 300),
  ADD COLUMN paid_for_by text CHECK (paid_for_by IS NULL OR char_length(trim(paid_for_by)) <= 200);

-- Index to bound fuzzy duplicate candidate lookups on large orgs
CREATE INDEX people_org_lower_last_name_idx
  ON public.people (org_id, lower(last_name), lower(first_name));

CREATE INDEX people_org_phone_idx
  ON public.people (org_id, phone)
  WHERE phone IS NOT NULL;
```

### 3.2 Merge Alias Tables (Preserve Secondary Unsubscribe & Referral Links)
```sql
CREATE TABLE public.person_unsubscribe_aliases (
  unsubscribe_token_hash text PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  key_version smallint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX person_unsubscribe_aliases_org_person_idx
  ON public.person_unsubscribe_aliases (org_id, person_id);

CREATE TABLE public.person_referral_aliases (
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  referral_code text NOT NULL CHECK (referral_code ~ '^[a-z0-9]{8,24}$'),
  person_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, referral_code),
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX person_referral_aliases_org_person_idx
  ON public.person_referral_aliases (org_id, person_id);
```
- `/api/unsubscribe` checks `public.people.unsubscribe_token_hash` first, then falls back to `public.person_unsubscribe_aliases` to resolve `(org_id, person_id)`.
- `create_or_update_rsvp` checks `public.people.referral_code` first, then falls back to `public.person_referral_aliases`.
- Both alias tables are repointed during `merge_supporter_people` so chained merges (`C → B → A`) keep every historical link alive!

### 3.3 `public.people_imports`
```sql
CREATE TABLE public.people_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  idempotency_key text NOT NULL CHECK (length(trim(idempotency_key)) BETWEEN 1 AND 128),
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 120 AND filename !~ E'[\\r\\n/\\\\]'),
  conflict_mode text NOT NULL CHECK (conflict_mode IN ('merge_fill_blanks', 'merge_overwrite_profile', 'skip_existing')),
  default_source_code text CHECK (default_source_code IS NULL OR char_length(default_source_code) <= 64),
  applied_tag_ids uuid[] NOT NULL DEFAULT '{}',
  total_rows integer NOT NULL CHECK (total_rows >= 0 AND total_rows <= 2000),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  merged_count integer NOT NULL DEFAULT 0 CHECK (merged_count >= 0),
  skipped_count integer NOT NULL DEFAULT 0 CHECK (skipped_count >= 0),
  error_count integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  -- Strictly capped at 100 entries; each entry { "row": int, "field": text, "code": enum } — ZERO raw cell values or SQLERRM
  row_errors jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(row_errors) = 'array' AND jsonb_array_length(row_errors) <= 100
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX people_imports_org_created_idx ON public.people_imports (org_id, created_at DESC);
```

### 3.4 `public.broadcast_emails`
Uses double-L `'cancelled'` everywhere to match `events.status`, `shifts.status`, and `rsvps.status`.

```sql
CREATE TABLE public.broadcast_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  queued_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  subject text NOT NULL CHECK (
    char_length(trim(subject)) BETWEEN 1 AND 200
    AND subject !~ E'[\\r\\n]'
  ),
  preview_text text CHECK (
    preview_text IS NULL
    OR (char_length(preview_text) <= 200 AND preview_text !~ E'[\\r\\n]')
  ),
  body_markdown text NOT NULL CHECK (char_length(trim(body_markdown)) BETWEEN 1 AND 20000),
  cta_label text CHECK (cta_label IS NULL OR char_length(trim(cta_label)) BETWEEN 1 AND 80),
  cta_url text CHECK (cta_url IS NULL OR cta_url ~ '^https://[^[:space:]/$.?#][^[:space:]]*$'),
  audience_type text NOT NULL CHECK (audience_type IN ('segment', 'event_attendees')),
  segment_id uuid,
  event_id uuid,
  event_rsvp_scope text CHECK (
    (audience_type = 'event_attendees' AND event_rsvp_scope IN ('confirmed', 'attended', 'all_active'))
    OR (audience_type = 'segment' AND event_rsvp_scope IS NULL)
  ),
  -- Derived strictly in SQL from saved_segments; never client-supplied
  requires_financial_access boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'sending', 'sent', 'cancelled')),
  recipient_snapshot_count integer NOT NULL DEFAULT 0 CHECK (recipient_snapshot_count >= 0),
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  suppressed_count integer NOT NULL DEFAULT 0 CHECK (suppressed_count >= 0),
  unknown_count integer NOT NULL DEFAULT 0 CHECK (unknown_count >= 0),
  bounced_count integer NOT NULL DEFAULT 0 CHECK (bounced_count >= 0),
  complained_count integer NOT NULL DEFAULT 0 CHECK (complained_count >= 0),
  queued_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id),
  FOREIGN KEY (segment_id, org_id) REFERENCES public.saved_segments(id, org_id) ON DELETE RESTRICT,
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE RESTRICT,
  CHECK (
    (audience_type = 'segment' AND segment_id IS NOT NULL AND event_id IS NULL)
    OR (audience_type = 'event_attendees' AND event_id IS NOT NULL AND segment_id IS NULL)
  ),
  CHECK ((cta_label IS NULL) = (cta_url IS NULL))
);

CREATE INDEX broadcast_emails_org_status_idx ON public.broadcast_emails (org_id, status, created_at DESC);
```

### 3.5 `public.broadcast_sends`
```sql
CREATE TABLE public.broadcast_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  broadcast_id uuid NOT NULL,
  person_id uuid,
  -- Per-broadcast salted SHA-256: encode(pg_catalog.sha256(convert_to(org_id || ':' || broadcast_id || ':' || lower(trim(email)), 'UTF8')), 'hex')
  recipient_email_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'processing', 'sent', 'failed', 'suppressed', 'cancelled', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_expires_at timestamptz,
  sent_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  payload_frozen_at timestamptz,
  rendered_payload jsonb, -- scrubbed to NULL 25h after terminal state via prune_expired_email_payloads()
  provider_message_id text,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 64), -- controlled error codes only
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (broadcast_id, org_id) REFERENCES public.broadcast_emails(id, org_id) ON DELETE CASCADE,
  -- Column-scoped ON DELETE SET NULL (person_id) preserves NOT NULL org_id!
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (person_id),
  UNIQUE (broadcast_id, recipient_email_hash)
);

CREATE INDEX broadcast_sends_drain_idx
  ON public.broadcast_sends (status, next_attempt_at ASC, claim_expires_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE UNIQUE INDEX broadcast_sends_provider_msg_uidx
  ON public.broadcast_sends (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX broadcast_sends_scrub_idx
  ON public.broadcast_sends (updated_at)
  WHERE rendered_payload IS NOT NULL AND status IN ('sent', 'failed', 'suppressed', 'cancelled', 'unknown');
```
`prune_expired_email_payloads()` is extended in this migration to also scrub `public.broadcast_sends.rendered_payload = NULL` for terminal rows past 25 hours.

---

## 4. Pillar 1 — CSV People Import

### 4.1 Bounds, Parsing & Schema Alignment
- **File size cap:** 2 MiB max (`413` above cap).
- **Row cap:** 2,000 data rows per import (`400` above cap; matches `people_imports.total_rows <= 2000`).
- **CSV parsing:** RFC 4180 compliant parser in `src/lib/people/csv-import.ts` (UTF-8 BOM stripping, quoted commas, escaped quotes, CRLF/LF). Rejects binary/non-UTF-8 files.
- **CSV formula sanitization:** Preserves valid database values (including leading `+` in E.164 phones); strips control characters (`\r`, `\t`, `\x00`) on text fields; any future CSV export neutralizes leading `=`, `+`, `-`, `@`.
- **Supported target columns (exact C1.5 schema alignment):**
  - Identity: `first_name` (required if new), `last_name` (required if new), `email` (**required on every row**, normalized `lower(trim())`), `phone` (optional, normalized via `normalizePhoneToE164`), `external_system` + `external_id` (`external_system` normalized `lower(btrim())` against exact C1.5 enum `('van', 'actblue', 'action_network', 'ngp')`; `actblue`/`ngp` gated in SQL via `private.actor_can_access_org_financials`).
  - Profile: `ward_precinct`, `preferred_language`, `skills` (`text[]`, split on `;` or `|`, normalized via `private.normalize_supporter_text_array(..., 20)`), `availability` (`text[]`, max 14), `interests` (`text[]`, max 20), `preferred_contact_method` (`'email' | 'phone' | 'sms' | 'any'`), `source_code`.
  - Contactability (one-way opt-out only): `do_not_contact`, `do_not_call`, `reminders_opt_out`, `broadcast_opt_out` — truthy values (`true`, `1`, `yes`, `y`) set flag to `true` and populate `*_at = coalesce(*_at, now())`; blank/falsy values **never** clear an existing `true` flag.
  - Notes: `notes` — on merge, appended as `existing || E'\n\n[Import YYYY-MM-DD]: ' || incoming` and deterministically truncated to 4,000 chars.

### 4.2 Duplicate Resolution & Concurrency Safety
- `import_people_batch` acquires `pg_advisory_xact_lock(hashtextextended('people_import:' || p_org_id::text, 0))` to serialize concurrent imports for the same org cleanly.
- First checks `people_imports (org_id, idempotency_key)`: if already present, returns the existing `people_imports` row immediately (100% idempotent on retry/double-submit).
- Validates `p_actor_user_id` + `p_actor_aal` inside SQL:
  - `merge_overwrite_profile` requires `admin (aal2)`.
  - Every `applied_tag_ids` entry must exist in `public.supporter_tags` for `p_org_id`.
- For each row (wrapped in its own PL/pgSQL `BEGIN ... EXCEPTION` savepoint block):
  1. Look up matches independently:
     - `v_email_match` by `(org_id, lower(email))`
     - `v_ext_match` by `person_external_ids(org_id, system, external_id)` (if provided)
     - `v_phone_matches` by `(org_id, phone)` (only if `v_email_match IS NULL AND v_ext_match IS NULL`, and **only if** matched person's email is not conflicting — since every `people` row has `email NOT NULL`, phone-matching is NOT used to merge across two different emails; if `email` doesn't match and `external_id` doesn't match, it creates a new person rather than silently merging household members who share a phone!).
  2. **Cross-identifier conflict check:** If `v_email_match IS NOT NULL AND v_ext_match IS NOT NULL AND v_email_match <> v_ext_match`, record `{ "row": i, "field": "external_id", "code": "identity_conflict" }` and skip row.
  3. **Financial ID check (per row, inside SQL):** If `external_system IN ('actblue', 'ngp')` and `NOT v_can_financial`, record `{ "row": i, "field": "external_system", "code": "forbidden_financial_id" }` and skip row.
  4. If matched (`v_target_person_id`):
     - **Always** apply incoming truthy opt-outs (`do_not_contact`, `do_not_call`, `reminders_opt_out`, `broadcast_opt_out`) with `_at` timestamps — **even in `skip_existing` mode**!
     - `skip_existing`: increment `skipped_count` and continue.
     - `merge_fill_blanks` / `merge_overwrite_profile`: update profile fields per mode (preserving existing `source_code` and `referrer_person_id`), append `notes` (truncated to 4,000 chars), attach `applied_tag_ids` (`ON CONFLICT DO NOTHING`, respecting 20-tag cap), and upsert `person_external_ids` if `(org_id, person_id, system)` is empty (or `external_id_conflict` if taken by another person).
  5. If unmatched: insert new `public.people` row using pre-generated Node UUID + HMAC `unsubscribe_token_hash` + `unsubscribe_key_version`, set `source_code = COALESCE(row.source_code, p_default_source_code)`, insert optional `person_external_ids`, attach `applied_tag_ids`.
- **Closed `row_errors` error code enum (ZERO `SQLERRM`, ZERO raw values):**
  `invalid_email`, `invalid_phone`, `missing_name`, `invalid_contact_method`, `invalid_external_system`, `forbidden_financial_id`, `identity_conflict`, `external_id_conflict`, `tag_limit_exceeded`, `constraint_violation`.

### 4.3 API Routes
- `POST /api/orgs/[orgSlug]/people/import/preview` — advisory read-only validation & match count preview (UI notes that live counts may differ slightly at commit time).
- `POST /api/orgs/[orgSlug]/people/import` — accepts `idempotency_key` + mapped rows, pre-generates UUIDs + HMAC unsubscribe hashes in Node, executes `import_people_batch`, writes `audit_log` (`action = 'people.imported'`, counts only — no filename or PII).
- `GET /api/orgs/[orgSlug]/people/imports` — lists recent `people_imports` for the org.

---

## 5. Pillar 2 — Admin Dedupe & Atomic Person Merge

### 5.1 Duplicate Candidate Detection
- `GET /api/orgs/[orgSlug]/people/duplicates` (`admin (aal2)` only):
  - Returns up to 50 candidate pairs in `org_id` grouped by:
    1. `exact_phone`: distinct `people` sharing the same non-null normalized E.164 `phone` (uses `people_org_phone_idx`).
    2. `same_name_different_email`: same normalized `(lower(last_name), lower(first_name))` with different emails (uses `people_org_lower_last_name_idx`).
  - Returns side-by-side summary metrics (name, email, phone, RSVP count, attended count, activity count, call count, `has_portal_account`, tags, contactability flags).

### 5.2 Atomic Merge RPC: `public.merge_supporter_people`
Signature:
```sql
public.merge_supporter_people(
  p_org_id uuid,
  p_actor_user_id uuid,
  p_actor_aal text,
  p_primary_person_id uuid,
  p_secondary_person_id uuid,
  p_field_overrides jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
```
**SQL-Verified Auth & Validation:**
- Verifies `p_org_id` is `active` and `p_actor_user_id` holds `role = 'admin'` in `memberships` with `p_actor_aal = 'aal2'` INSIDE SQL (`403` otherwise).
- Rejects `p_primary_person_id = p_secondary_person_id` (`400`).
- Validates `p_field_overrides` against strict allowlist of keys (`first_name`, `last_name`, `email`, `phone`, `preferred_language`, `ward_precinct`, `preferred_contact_method`, `source_code`, `owner_person_id`, `external_ids`). Scalar keys accept ONLY `'primary' | 'secondary'`; `external_ids` is an object mapping `system IN ('van', 'actblue', 'action_network', 'ngp')` to `'primary' | 'secondary'`.

**Strict Lock Order & Pre-Flight Conflict Guards:**
1. Lock all `shifts` referenced by any active RSVP of either person (`ORDER BY id ASC FOR UPDATE`).
2. Lock both `people` rows (`ORDER BY id ASC FOR UPDATE`); verify both exist in `p_org_id` (`404` otherwise). Capture both rows into `v_primary` and `v_secondary`.
3. Lock all `call_queue_items` belonging to either person (`ORDER BY id ASC FOR UPDATE`).
4. **Active Call Lease Guard:** If any locked `call_queue_items` row has `status = 'leased' AND lease_expires_at > now()`, raise `409 active_call_lease`. Release any expired leases (`status = 'leased' AND lease_expires_at <= now()` → `status = 'pending', leased_by = NULL, lease_expires_at = NULL`).
5. **Portal Account Guards:** Lock `person_accounts` for both people (`ORDER BY id ASC FOR UPDATE`).
   - If BOTH primary and secondary have `person_accounts` rows pointing to different `user_id`s → raise `409 dual_portal_accounts`.
   - Compute `v_surviving_email := CASE WHEN p_field_overrides->>'email' = 'secondary' THEN v_secondary.email ELSE v_primary.email END`.
   - If ONLY secondary has a `person_accounts` row AND `v_secondary.email <> v_surviving_email` → raise `409 portal_email_mismatch` (prevents moving a household member's login onto a different email or causing a future split-account deadlock; admin must either adopt secondary's email or unlink the portal account first).

**Complete 15-FK Migration Matrix (+ 2 Alias Tables):**

| # | Table & FK Column | Constraint / Collision Rule | Atomic Merge Action |
|---|---|---|---|
| 1 | `rsvps(person_id, org_id)` | `rsvps_active_shift_person_idx` (`status <> 'cancelled'`) | For any `shift_id` where both primary & secondary have an active (`status <> 'cancelled'`) RSVP: rank by **`attended (3) > no_show (2) > confirmed (1)`** (primary wins ties). Set the losing RSVP's `status = 'cancelled'` (preserving history, emitting **no** supporter cancellation email). Repoint all secondary `rsvps` to `p_primary_person_id`. (Shift headcount is dynamically derived from active RSVPs, so no counter drift is possible!) |
| 2 | `event_manage_tokens(person_id, org_id)` | Old manage links for secondary | Delete secondary's `event_manage_tokens` (revoking old secondary manage links so they cannot mutate primary's RSVPs; primary's existing tokens remain valid and supporters can always manage via `/me`). |
| 3 | `email_outbox(person_id, org_id)` | Frozen payloads targeting secondary email | If `v_secondary.email <> v_surviving_email`, mark secondary's `pending`/`claimed` `email_outbox` rows `status = 'failed', last_error = 'person_merged'`. Repoint all secondary `email_outbox` rows to `p_primary_person_id`. |
| 4 | `followup_sends(person_id, org_id)` | `UNIQUE (org_id, person_id, event_id, shift_local_date, channel)` | Cancel unsent `claimed`/`failed` secondary rows if `v_secondary.email <> v_surviving_email`. For any `(event_id, shift_local_date, channel)` collision between primary and secondary: keep the stronger row (`sent > unknown > claimed > failed`, tie-break `post_shift_thanks > missed_shift_reengage`), delete the losing row, then repoint remaining secondary rows to `p_primary_person_id`. |
| 5 | `person_accounts(person_id, org_id)` | `UNIQUE (user_id, org_id)`, `UNIQUE (person_id, org_id)` | Guards already passed. If only secondary has a row, `UPDATE person_accounts SET person_id = p_primary_person_id`. |
| 6 | `supporter_activities(person_id, org_id)` | None | Repoint all secondary rows to `p_primary_person_id`. |
| 7 | `supporter_activities(created_by_person_id, org_id)` | None | Repoint `created_by_person_id` to `p_primary_person_id`. |
| 8 | `people(referrer_person_id, org_id)` | `CHECK (referrer_person_id <> id)` | Repoint `referrer_person_id = p_secondary` to `p_primary`, EXCEPT on `id = p_primary` set `referrer_person_id = NULL`. |
| 9 | `people(owner_person_id, org_id)` | Self-ownership guard | Repoint `owner_person_id = p_secondary` to `p_primary`, EXCEPT on `id = p_primary` set `owner_person_id = NULL`. |
| 10 | `rsvps(referrer_person_id, org_id)` | None | Repoint `referrer_person_id` to `p_primary_person_id`. |
| 11 | `person_external_ids(person_id, org_id)` | `UNIQUE (org_id, person_id, system)` & `UNIQUE (org_id, system, external_id)` | For each `system`: if only secondary has a row, repoint to primary. If both have a row, keep chosen winner (`p_field_overrides->'external_ids'->>system`, default `'primary'`), delete loser, and record `{ system, discarded_sha256 }` in `audit_log`. |
| 12 | `person_tags(person_id, org_id)` | `PRIMARY KEY (org_id, person_id, tag_id)` | Union tags onto primary with `ON CONFLICT DO NOTHING` (enforcing 20-tag cap by keeping primary's tags first, then oldest secondary tags); delete secondary's `person_tags`. |
| 13 | `call_queue_items(person_id, org_id)` + `call_results(queue_item_id, session_id, person_id, org_id, session_type)` | `UNIQUE (session_id, person_id)` + composite FK | Expired leases already released. Compute surviving person DNC (`v_surviving_dnc_call := v_primary.do_not_call OR v_secondary.do_not_call OR v_primary.do_not_contact OR v_secondary.do_not_contact`). **Case A (primary already in session):** Merge state onto primary's queue item using precedence **`dnc_suppressed > completed > skipped > pending`** (force `dnc_suppressed` if `v_surviving_dnc_call`), `attempt_count = LEAST(32767, primary.attempt_count + secondary.attempt_count)`, `not_before = CASE WHEN merged_status = 'pending' THEN GREATEST(primary.not_before, secondary.not_before) ELSE NULL END`, keep latest `last_disposition`; repoint secondary's `call_results` to `(primary_queue_item_id, p_primary_person_id)`; delete secondary's `call_queue_items`. **Case B (primary absent from session):** Insert cloned `call_queue_items` for primary preserving exact cleaned status (forced to `dnc_suppressed` if `v_surviving_dnc_call`), `attempt_count`, `not_before`, `last_disposition`; repoint secondary's `call_results` to `(new_queue_item_id, p_primary_person_id)`; delete secondary's `call_queue_items`. |
| 14 | `call_results(caller_person_id, org_id)` | None | Repoint `caller_person_id` to `p_primary_person_id`. |
| 15 | `broadcast_sends(person_id, org_id)` (New) | `UNIQUE (broadcast_id, recipient_email_hash)` | Cancel secondary's `pending` sends if `v_secondary.email <> v_surviving_email` (so old email isn't mailed); repoint all secondary `broadcast_sends` to `p_primary_person_id`. |
| 16–17 | `person_unsubscribe_aliases`, `person_referral_aliases` | Preserve old links | Repoint any existing aliases of secondary to primary, then insert secondary's `unsubscribe_token_hash` (if distinct) and `referral_code` (if non-null and not adopted by primary) as aliases pointing to `p_primary_person_id` (`ON CONFLICT DO NOTHING`). |

**Delete Secondary BEFORE Updating Primary's Unique Fields (Zero Collision):**
1. `DELETE FROM public.people WHERE id = p_secondary_person_id AND org_id = p_org_id;`
2. `UPDATE public.people SET ... WHERE id = p_primary_person_id AND org_id = p_org_id;`
   - **Conservative OR-merge of all 4 opt-out/DNC flags + timestamps:**
     - `do_not_contact = v_primary.do_not_contact OR v_secondary.do_not_contact`
     - `do_not_contact_at = CASE WHEN (v_primary.do_not_contact OR v_secondary.do_not_contact) THEN LEAST(v_primary.do_not_contact_at, v_secondary.do_not_contact_at) ELSE NULL END` (fallback `now()`)
     - Same exact rule for `do_not_call` / `do_not_call_at` and `broadcast_opt_out` / `broadcast_opt_out_at`.
     - `reminders_opt_out = v_primary.reminders_opt_out OR v_secondary.reminders_opt_out`.
   - **`bad_email` / `bad_phone`:** Inherit from whichever record supplied the surviving `email` / `phone`.
   - **Array fields (`skills`, `availability`, `interests`):** Set-union via `private.normalize_supporter_text_array` (capped at 20/14/20).
   - **Notes:** Concatenate if both non-blank (`primary || E'\n\n[Merged YYYY-MM-DD]: ' || secondary`) and truncate to 4,000 chars.
3. Insert `audit_log` (`action = 'person.merged'`, `target_id = p_primary_person_id`, metadata with `secondary_person_id`, `moved_counts`, and `discarded_external_ids` hashes — zero PII).

---

## 6. Pillar 3 — Broadcast Email

### 6.1 Drafts, Financial Access & Queueing (`queue_broadcast_email`)
- `create_broadcast_email` / `update_broadcast_email` / `delete_broadcast_email` (`SECURITY DEFINER`, `service_role`-only):
  - Derive `requires_financial_access` strictly in SQL from `saved_segments.requires_financial_access` (or `false` for `event_attendees`).
  - Enforce `private.actor_can_access_org_financials(p_org_id, p_actor_user_id, p_actor_aal)` inside SQL on every read/estimate/write/test-send when `requires_financial_access = true`.
- `queue_broadcast_email(p_org_id, p_actor_user_id, p_actor_aal, p_broadcast_id, p_expected_updated_at, p_expected_segment_hash)`:
  - Verifies `admin (aal2)` inside SQL (`403` otherwise) and `org.status = 'active'`.
  - Locks `broadcast_emails` row (`FOR UPDATE`), verifies `status = 'draft'` (`409` otherwise) and `updated_at = p_expected_updated_at` (`409 draft_modified` if changed since review).
  - If `audience_type = 'segment'`: re-reads live `saved_segments`, verifies `sha256(filter_spec::text) = p_expected_segment_hash` (`409 segment_modified`), verifies `private.actor_can_access_org_financials(...)` if `requires_financial_access = true`, and evaluates `private.segment_matching_people(p_org_id, filter_spec, v_can_financial, false)`.
  - If `audience_type = 'event_attendees'`: selects distinct `people` with `rsvps` on `event_id` matching `event_rsvp_scope`: `confirmed` (`r.status = 'confirmed'`), `attended` (`r.status = 'attended'`), `all_active` (`r.status IN ('confirmed', 'attended')`).
  - **Hard Eligibility Filter:**
    - `p.do_not_contact = false AND p.bad_email = false AND p.broadcast_opt_out = false`
    - `NOT EXISTS (SELECT 1 FROM public.email_suppressions es WHERE es.email = lower(p.email))`
  - **Count BEFORE insert:** Counts distinct eligible emails first. Rejects `0` (`400 empty_audience`) or `> 5000` (`400 recipient_cap_exceeded`) before inserting any `broadcast_sends`.
  - Inserts into `broadcast_sends` with per-broadcast salted `recipient_email_hash = encode(pg_catalog.sha256(convert_to(p_org_id::text || ':' || p_broadcast_id::text || ':' || lower(p.email), 'UTF8')), 'hex')` (`ON CONFLICT DO NOTHING`).
  - Updates `broadcast_emails` (`status = 'queued'`, `queued_at = now()`, `queued_by_user_id = p_actor_user_id`, `recipient_snapshot_count = v_count`) and writes `audit_log` (`action = 'broadcast.queued'`).

### 6.2 Rendering, Test-Send & RFC 8058 Unsubscribe
- **Safe Markdown renderer (`src/lib/email/broadcast.ts`):** Escapes all HTML entities first; supports paragraphs, `**bold**`, `*italic*`, `- ` bullet lists, and `[label](https://...)` links (strictly `https://`, rejects `javascript:`, `data:`, images, and raw HTML).
- **Branded Layout & Compliance Footer:** Uses the Taro Brand Kit HTML/CSS card shell, renders `org_private_settings.paid_for_by` and `mailing_address` when configured, and includes a visible "Unsubscribe from campaign updates" link.
- **RFC 8058 One-Click Unsubscribe:** Derives the **raw** HMAC token in Node via `src/lib/tokens.ts` (`deriveUnsubscribeToken(person.id, person.unsubscribe_key_version)`) and appends `&scope=broadcast` to `/api/unsubscribe` (never exposing `unsubscribe_token_hash`). When `scope=broadcast` is passed to `/api/unsubscribe`, it sets `people.broadcast_opt_out = true, broadcast_opt_out_at = now()` (leaving `reminders_opt_out` untouched!).
- **Test-Send (`POST /api/orgs/[orgSlug]/broadcasts/[broadcastId]/test-send`):** Sends `[TEST] <subject>` strictly to the authenticated actor's own verified `auth.users.email`, uses an inert `#test-unsubscribe` link, enforces financial access on financial segments, and rate-limits to 5 test sends per broadcast per hour.

### 6.3 Cron Phase 4 Drain, Cancel & Idempotent Webhook Attribution
- **`cancel_broadcast_email(p_org_id, p_actor_user_id, p_actor_aal, p_broadcast_id)`:** Verifies `admin (aal2)`, locks `broadcast_emails` (`FOR UPDATE`), rejects if already `sent`/`cancelled`, sets `status = 'cancelled', cancelled_at = now()`, marks all `pending` `broadcast_sends` as `'cancelled'`, writes `audit_log`.
- **`claim_broadcast_sends_batch(p_limit integer DEFAULT 25, p_per_org_cap integer DEFAULT 50)`:**
  - Marks frozen rows past 23h as `status = 'unknown', last_error = 'idempotency_window_expired'` and increments `broadcast_emails.unknown_count`.
  - Claims eligible rows **only** where parent `broadcast_emails.status IN ('queued', 'sending')` AND `((bs.status = 'pending' AND bs.next_attempt_at <= now()) OR (bs.status = 'processing' AND bs.claim_expires_at <= now()))` AND `bs.attempt_count < 3` using `FOR UPDATE OF bs SKIP LOCKED`, with a per-org cap (`ROW_NUMBER() OVER (PARTITION BY bs.org_id ...)`) for multi-tenant fairness.
  - Sets `status = 'processing'`, `attempt_count = attempt_count + 1`, `claim_expires_at = now() + interval '5 minutes'`, transitions parent `broadcast_emails.status` from `'queued'` to `'sending'`.
- **Cron Phase 4 (`src/app/api/cron/reminders/route.ts`):**
  - Loops `claim_broadcast_sends_batch(25, 50)` while within the **15-second** phase budget (with `150ms` inter-send throttle ≈ 60–85 sends per 15-min run; UI displays realistic drain ETA for large lists).
  - Immediately before calling Resend for each claimed row:
    1. Re-checks parent `broadcast_emails.status IN ('queued', 'sending')` — if `'cancelled'`, marks send `'cancelled'` and skips!
    2. Re-checks live `people` row: if deleted (`person_id IS NULL`), email changed (salted hash mismatch), `do_not_contact = true`, `bad_email = true`, `broadcast_opt_out = true`, or in `email_suppressions`, marks send `'suppressed'`, increments `broadcast_emails.suppressed_count`, and skips!
    3. Freezes `rendered_payload` on first attempt (`payload_frozen_at = now()`), sends with Resend `Idempotency-Key: broadcast-send:<id>` and Resend tag `broadcast_send_id: <id>`.
  - Conditional completion RPC: updates `broadcast_emails` to `status = 'sent', completed_at = now()` strictly `WHERE status IN ('queued', 'sending') AND NOT EXISTS (... pending/processing ...)` — never overwrites `'cancelled'`.
- **Idempotent Resend Webhook Attribution (`src/app/api/webhooks/resend/route.ts`):**
  - Matches `broadcast_sends` by `provider_message_id` (or fallback `tags.broadcast_send_id` for early webhook delivery).
  - For hard bounce: `UPDATE broadcast_sends SET bounced_at = now() WHERE id = ... AND bounced_at IS NULL` → increments `broadcast_emails.bounced_count` **only when `ROW_COUNT = 1`**.
  - For complaint: `UPDATE broadcast_sends SET complained_at = now() WHERE id = ... AND complained_at IS NULL` → increments `broadcast_emails.complained_count` **only when `ROW_COUNT = 1`**.
  - Existing global `email_suppressions` + `people.bad_email` / `broadcast_opt_out` updates continue to run.

---

## 7. Pillar 4 — `/me` Supporter Self-Service

### 7.1 Audited Self-Service Profile RPC (`update_supporter_profile_from_portal`)
- `GET /api/orgs/[orgSlug]/me` expands its allowlisted `people` projection to:
  `id, first_name, last_name, email, phone, preferred_language, availability, interests, preferred_contact_method, reminders_opt_out, broadcast_opt_out, created_at`
  plus upcoming `confirmed` RSVPs with sibling active shifts for the same published event.
- `PATCH /api/orgs/[orgSlug]/me`:
  - Strict Zod `.strict()` schema matching C1.5 types:
    - `first_name` (optional trimmed string, 1–80)
    - `last_name` (optional trimmed string, 1–80)
    - `phone` (optional nullable string, normalized to E.164)
    - `preferred_language` (optional nullable string, max 32)
    - `availability` (optional `string[]`, max 14, normalized via `private.normalize_supporter_text_array`)
    - `interests` (optional `string[]`, max 20, normalized via `private.normalize_supporter_text_array`)
    - `preferred_contact_method` (optional nullable `'email' | 'phone' | 'sms' | 'any'`)
    - `reminders_opt_out` (optional boolean)
    - `broadcast_opt_out` (optional boolean — UI displays clear consent copy when re-enabling; global `email_suppressions` always overrides)
  - Calls `update_supporter_profile_from_portal(p_org_id, p_actor_user_id, ...)` (`SECURITY DEFINER`, `service_role`-only):
    - Derives `person_id` from `public.person_accounts(org_id, user_id)` inside SQL (`403` if unlinked).
    - Resets `bad_phone = false` **only when** `v_new_phone IS NOT NULL AND v_new_phone IS DISTINCT FROM v_existing.phone`.
    - Updates `broadcast_opt_out_at` consistently (`now()` when flipping to `true`, `NULL` when flipping to `false`).
    - Writes `audit_log` (`action = 'supporter.portal_profile_updated'`, zero PII).

### 7.2 Self-Service Upcoming RSVP Cancel & Reschedule RPCs
- **`cancel_supporter_rsvp_from_portal(p_org_id, p_actor_user_id, p_rsvp_id)`:**
  - Derives `person_id` from `person_accounts(org_id, user_id)` inside SQL.
  - Locks `shifts` row → `people` row → `rsvps` row (global lock order).
  - Re-validates inside transaction: `org.status = 'active'`, `rsvp.person_id = v_person_id`, `rsvp.status = 'confirmed'` (blocks race with check-in marking `'attended'`), `shift.status = 'active'`, `shift.starts_at > now()`.
  - Updates `rsvp.status = 'cancelled'`, queues `email_outbox` (`kind = 'rsvp_cancelled'`, `ics_method = 'CANCEL'`), writes `audit_log`.
- **`reschedule_supporter_rsvp_from_portal(p_org_id, p_actor_user_id, p_rsvp_id, p_target_shift_id, p_manage_token_id, p_manage_hash, p_manage_key_ver)`:**
  - Derives `person_id` from `person_accounts(org_id, user_id)` inside SQL.
  - Locks `[current_shift_id, p_target_shift_id]` in deterministic `ORDER BY id ASC FOR UPDATE`, then `people`, then `rsvps`.
  - Re-validates inside transaction: `org.status = 'active'`, `event.status = 'published'`, both shifts belong to the same event in `p_org_id`, both shifts are `active` and `starts_at > now()`, `rsvp.status = 'confirmed'`, no existing active (`status <> 'cancelled'`) RSVP for `(p_target_shift_id, v_person_id)`, and `target_shift` has remaining capacity (`COUNT(*) WHERE status IN ('confirmed', 'attended', 'no_show') < capacity`).
  - Marks old RSVP `status = 'cancelled'`, inserts new `'confirmed'` RSVP on `p_target_shift_id` (cleanly compatible with any prior `'cancelled'` RSVP on target shift), inserts manage token, queues `email_outbox` (`kind = 'rsvp_changed'`, carrying both cancelled old shift for ICS `CANCEL` and new shift for ICS `REQUEST`), writes `audit_log`.

---

## 8. UI Surfaces (Taro Brand Kit Aligned)

1. **Import People Wizard (`/org/[orgSlug]/people/import`):** Upload CSV → Map Columns & Conflict Mode (`merge_overwrite_profile` shown only to `admin (aal2)`; `actblue`/`ngp` shown only to financial-authorized `aal2`) → Advisory Preview & Commit (with generated `idempotency_key`) + Recent Imports History table.
2. **Duplicates & Merge Console (`/org/[orgSlug]/people/duplicates`, `admin (aal2)` only):** Candidate pairs list + side-by-side Merge Drawer with primary/secondary radio selectors for conflicting fields, read-only banner showing OR-merged DNC/opt-out flags, and merge confirmation.
3. **Broadcast Email Hub (`/org/[orgSlug]/broadcasts` & `/org/[orgSlug]/broadcasts/[broadcastId]`):** Status badges & delivery/suppressed/unknown/bounce/complaint counts; Composer with Audience Picker (Saved Segment or Event Attendees + live eligible count + estimated drain duration for large lists), Markdown body + CTA, self-only Test Send, and `admin (aal2)` Send / Cancel controls.
4. **Supporter Portal (`/me`):** Editable "Your Profile & Preferences" card (including separate Event Reminders vs. Campaign Updates toggles with explicit consent copy) + inline "Cancel" / "Switch Shift" controls on upcoming RSVPs.

---

## 9. Stage-Gated Implementation Plan (5 Stages)

- **Stage C3a-1 — Database Schema, RPCs & Security Audit:**
  - Migration `20270101000001_batch_c3a_import_dedupe_broadcast_self_service.sql` (schema additions, alias tables, `people_imports`, `broadcast_emails`, `broadcast_sends`, updated `prune_expired_email_payloads` & `create_or_update_rsvp` referral alias lookup, and all new `SECURITY DEFINER` RPCs).
  - Regenerate DB types, update Stage 7 security audit counts, write DB/RLS/RPC tests (including all 15-FK merge scenarios, shared-shift attendance precedence, adopted secondary email/referral/unsubscribe aliases, active-lease & portal-email-mismatch guards, 2,000-row import with savepoint error isolation, and financial segment gating).
- **Stage C3a-2 — CSV Import & Admin Dedupe/Merge APIs:**
  - RFC 4180 parser & validator (`src/lib/people/csv-import.ts`), import preview/commit/history routes, duplicate candidate & merge routes, integration tests.
- **Stage C3a-3 — Broadcast Email APIs, Cron Phase 4 Drain, Unsubscribe Scope & Resend Webhook:**
  - Safe Markdown email renderer (`src/lib/email/broadcast.ts`), `/api/unsubscribe` `scope=broadcast` + alias table fallback, broadcast CRUD/test-send/send/cancel routes, cron Phase 4 drain (cancel race, 5-min stale lease reclaim, 23h/25h cutoff/scrub, per-org cap), idempotent Resend webhook bounce/complaint attribution, integration tests.
- **Stage C3a-4 — `/me` Self-Service APIs + All Batch C3a UI Surfaces:**
  - `GET`/`PATCH /api/orgs/[orgSlug]/me`, `/me/rsvps/[rsvpId]/cancel`, `/me/rsvps/[rsvpId]/reschedule` + tests; Import Wizard, Duplicates/Merge Console, Broadcast Hub/Composer, `/me` Self-Service UI, Org Settings disclosure fields (`mailing_address`, `paid_for_by`), and Org Nav links.
- **Stage C3a-5 — End-to-End Acceptance Suite & Roadmap Closeout:**
  - `tests/integration/batch-c3a/stage-c3a-5-acceptance.test.ts` covering all 4 end-to-end journeys (including clicking secondary's old unsubscribe link post-merge, cancel-during-failure broadcast race, and 2,000-row import with 1 bad row), full verification gate (`db reset`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, full Vitest suite solo), and `ROADMAP.md` / `CHANGELOG.md` closeout.
