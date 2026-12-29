# Batch C3b Build Spec — Complete Events, Organizing CRM & Acquisition

- **Status:** v1.0 Frozen — Hardened via Blind Model Council Round 6
- **Target Branch / Baseline:** Built on `main` after Batch C3a (`15` migrations, `38` public tables, `77` `SECURITY DEFINER` RPCs, `76` test files / `293` tests, Node.js 24 CI)
- **Next Migration:** `supabase/migrations/20270103000001_batch_c3b_events_crm_acquisition.sql`
- **Product Positioning:** Completes Taro's supporter relationship management and volunteer mobilization core as a \$0-accessible Mobilize / VAN MyCampaign alternative for truly grassroots electoral and issue campaigns. Every feature in Batch C3b runs purely on Postgres + Next.js + existing Resend email infrastructure at **\$0 incremental SaaS cost**.

---

## 1. Scope, Reuse Inventory & Explicit Non-Goals

### Existing Repo Primitives to Reuse Verbatim (Do NOT Recreate)
- **Referral schema (Batch C1 / Stage C3a-1):** `people.referral_code`, `people.referrer_person_id`, `rsvps.referrer_person_id`, and `public.person_referral_aliases` already exist in Postgres. Reuse them verbatim.
- **Stage 4 & C3a RSVP RPCs:** `public.create_or_update_rsvp`, `public.cancel_rsvp`, `public.change_rsvp_shifts` (`20261224000001_stage4_rsvp_and_rate_limit_rpcs.sql`), plus portal RPCs (`cancel_supporter_rsvp_from_portal`, `reschedule_supporter_rsvp_from_portal`) and organizer RSVP/shift RPCs.
- **CSV utilities (`src/lib/csv.ts`):** Reuse `neutralizeCsvFormula`, `formatCsvCell`, `serializeCsv`, `sanitizeCsvFilename`, and `buildCsvDownloadHeaders`, extending `neutralizeCsvFormula` to also neutralize full-width formula prefixes (`＝`, `＋`, `－`, `＠`) and leading `\n` before `=+-@`.

### In Scope (3 Pillars)
1. **Pillar 1 — Complete Events (Mobilize Parity):**
   - **Recurring Events (`event_series`):** Weekly, biweekly, or monthly recurring series (2–26 occurrences, max 6 months ahead enforced in SQL) materialized as standard `public.events` + `public.shifts` rows linked via `events.series_id`. Idempotent via `client_request_id`, DST-safe local wall-clock regeneration, `monthly_rule = 'day_of_month_clamp'` (Jan 31 → Feb 28/29 → Mar 31), and `events.series_detached_at` so single-instance edits are skipped on bulk future edits by default.
   - **Shift Waitlists (`shift_waitlist_entries`):** Optional per-shift FIFO waitlist (`shifts.waitlist_enabled`). Deadlock-free atomic auto-promotion (no `SKIP LOCKED`) across all cancel, reschedule, capacity-increase, and merge paths, with automatic cleanup of ineligible entries and full waitlist closure on shift/event/series cancellation.
   - **Volunteer Host Flow & Printable/QR Check-In (`event_hosts`):** Revocable, time-bounded, HMAC-hashed host check-in link (`/h/[token]`) granting strictly scoped day-of check-in & capped walk-in access for a single event (never staff org access; zero email/phone/notes/financial exposure), plus printable sign-in sheet and offline SVG QR code.
   - **Public Org Event Hub (`/[orgSlug]`):** Event-type and format (`in_person` / `virtual`) filters, recurring series grouping ("Next date + N more"), waitlist availability badge (`has_waitlist`, never exact counts), and prominent CTA to `/[orgSlug]/join`.

2. **Pillar 2 — Organizing CRM Beef-Up:**
   - **Follow-Up Queue (`people.next_follow_up_at`, `people.next_follow_up_note`):** Indexed organizer follow-up queue (`overdue`, `today`, `upcoming`, `all`) and atomic `log_supporter_touch_with_followup` RPC, paired with a client-side 1-click "Copy personal text / Open in Mail" helper.
   - **Auto-Computed Engagement Ladder:** Single-pass set-based CTE classification (`new`, `signed_up`, `active`, `core_leader`, `lapsed`) using one canonical `last_engagement_at`, surfaced in People directory/profiles and filterable via `saved_segments`.
   - **Bulk Actions (`bulk_update_supporters`):** All-or-nothing single-transaction bulk `add_tags` (respecting 20-tag cap under row lock), `remove_tags`, `assign_owner`, and `set_follow_up` (max 500 deduplicated person IDs).
   - **Pre-Built Starter Segments (`seed_starter_segments_for_org`):** Idempotent 1-click seeding of 5 proven non-financial organizing segments using explicitly supported `filter_spec` keys.

3. **Pillar 3 — Acquisition, Personal Share Kit & Action Network CSV Bridge:**
   - **Evergreen Volunteer Signup Form (`/[orgSlug]/join` + `POST /api/public/[orgSlug]/join`):** Standalone public signup with server-verified Cloudflare Turnstile, salted IP + email-hash rate limiting, honeypot field, UTM/`source_code`/`ref` attribution, and zero-enumeration, zero-mutation-on-existing-email `upsert_supporter_from_join_form` RPC.
   - **Personal Share Kit (`/app/[orgSlug]/me`):** Lazily provisioned org-scoped `people.referral_code`, copyable hub/join links, offline SVG QR code, ready-to-paste blurbs, and privacy-safe aggregate **"Volunteers You've Brought"** integer count (zero peer PII). Staff see "Recruited by / Recruited (N)" rollups on supporter profiles.
   - **General CSV Exports & Action Network CSV Bridge:**
     - `GET /api/orgs/[orgSlug]/exports/people.csv` (general & `format=action_network`, fixed non-financial column allowlist, segment-filtered with server-side `(id, org_id)` lookup and `aal2` financial gate, 10,000-row cap, DNC exclusion on Action Network export, PII-free `audit_log`).
     - `GET /api/orgs/[orgSlug]/events/[eventId]/roster.csv` (shift attendee/waitlist roster export).
     - Action Network CSV importer aliases in `src/lib/people/csv-import.ts` separating `unsubscribed` (`broadcast_opt_out = true`) from `bounced` (`bad_email = true`).

### Explicit Non-Goals (Held for Later Batches)
- **Batch C3c (Beta Essentials — immediately after C3b):** Self-serve workspace signup, onboarding + deletable sample workspace data, verified team invites, Turnstile on signup, fair-use broadcast email caps, final `/privacy` & `/terms`, workspace export/pause/delete, in-app feedback, error tracking, and backup restore drill.
- **Batch B (Post-Beta):** Voter-universe phonebanking, Scale to Win (STW) bridge, VAN round-trip, single-blind GOTV experiment seam.
- **Post-Beta Relational Polish:** Vote Tripling, volunteer gamification/streaks/milestones, leaderboards.
- **Post-Pricing (After Beta):** Stripe billing (\$50/mo Supported), SMS/Twilio, paid API integrations.

---

## 2. Global Lock Hierarchy & Permission Matrix

### 2.1 Extended Global Lock Hierarchy (Deadlock Prevention)
Every Batch C3b RPC acquiring multiple `FOR UPDATE` locks MUST follow this strict ascending order:
1. `public.event_series` (`ORDER BY id ASC`)
2. `public.events` (`ORDER BY id ASC`)
3. `public.shifts` (`ORDER BY id ASC`)
4. `public.people` (`ORDER BY id ASC`)
5. `public.call_queue_items` (`ORDER BY id ASC`)
6. `public.rsvps` (`ORDER BY id ASC`)
7. `public.shift_waitlist_entries` (`ORDER BY id ASC`)
8. Child tables (`person_accounts`, `person_external_ids`, `followup_sends`, `broadcast_sends`, `event_hosts`)

**Critical Deadlock Rule:** Because inserting an `rsvps` row takes a `FOR KEY SHARE` lock on `people` (level 4) and `shifts` (level 3), **no RPC may lock `rsvps` (6) or `shift_waitlist_entries` (7) before locking every involved `shifts` (3) and `people` (4) row in `id ASC` order**. Both waitlist promotion and `merge_supporter_people` obey this exact sequence.

### 2.2 Role, MFA & Permission Matrix

| Capability | `admin` (`aal2`) | `organizer` (`aal1`, non-financial) | `organizer` (`aal2`, `can_call_time`) | `supporter` (`/me`) | Platform Admin | Public / Host Token |
|---|---|---|---|---|---|---|
| Recurring series CRUD & bulk cancel | Allow | Allow | Allow | Deny | Deny | Deny |
| Toggle `waitlist_enabled` / view waitlist | Allow | Allow | Allow | Deny | Read-only | Public join only (via `/rsvp`) |
| Assign/revoke `event_hosts` & host link | Allow | Allow | Allow | Deny | Deny | Deny |
| Host check-in & walk-in (`/h/[token]`) | N/A | N/A | N/A | N/A | Deny | Allow (1 event, valid token, active org) |
| Follow-up queue (`GET /people/follow-ups`) | Allow | Allow | Allow | Deny | Allow (redacts `next_follow_up_note`) | Deny |
| `log_touch`, bulk actions, seed starters | Allow | Allow | Allow | Deny | Deny | Deny |
| CSV exports (`people.csv`, `roster.csv`, non-financial) | Allow | Allow | Allow | Deny | **Deny (`403`)** | Deny |
| CSV export of financial segment | Allow | Deny (`403`) | Allow | Deny | **Deny (`403`)** | Deny |
| Public `/[orgSlug]/join` signup | N/A | N/A | N/A | N/A | N/A | Allow (Turnstile + rate limit) |
| Personal Share Kit (`/me`) | N/A | N/A | N/A | Allow (own `person_id`) | Deny | Deny |

---

## 3. Database Schema & Migration

File: `supabase/migrations/20270103000001_batch_c3b_events_crm_acquisition.sql`

All new tables live in `public`, enable + force RLS, revoke `PUBLIC, anon, authenticated` write privileges, grant `ALL` to `service_role`, and use composite foreign keys. All new `SECURITY DEFINER` RPCs set `SET search_path = pg_catalog, public` and grant `EXECUTE` strictly to `service_role`.

### 3.1 Additions to Existing Tables & Supporting Indexes
```sql
-- 1. Recurring series linkage + detachment tracking on public.events
ALTER TABLE public.events
  ADD COLUMN series_id uuid,
  ADD COLUMN occurrence_index smallint CHECK (occurrence_index IS NULL OR occurrence_index BETWEEN 1 AND 26),
  ADD COLUMN series_detached_at timestamptz;

-- 2. Per-shift waitlist opt-in + composite unique key on public.shifts (prevents cross-event waitlist mismatch)
ALTER TABLE public.shifts
  ADD COLUMN waitlist_enabled boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT shifts_id_event_org_uniq UNIQUE (id, event_id, org_id);

-- 3. Organizer follow-up tracking on public.people
ALTER TABLE public.people
  ADD COLUMN next_follow_up_at timestamptz,
  ADD COLUMN next_follow_up_note text CHECK (
    next_follow_up_note IS NULL OR char_length(trim(next_follow_up_note)) <= 500
  );

CREATE INDEX people_org_followup_idx
  ON public.people (org_id, next_follow_up_at ASC)
  WHERE next_follow_up_at IS NOT NULL;

CREATE INDEX people_org_owner_followup_idx
  ON public.people (org_id, owner_person_id, next_follow_up_at ASC)
  WHERE next_follow_up_at IS NOT NULL;

-- 4. Engagement ladder set-based aggregation index on rsvps
CREATE INDEX IF NOT EXISTS rsvps_org_person_status_idx
  ON public.rsvps (org_id, person_id, status);
```

### 3.2 `public.event_series` (org-staff SELECT via RLS)
```sql
CREATE TABLE public.event_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  client_request_id text CHECK (client_request_id IS NULL OR char_length(client_request_id) BETWEEN 8 AND 128),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 1 AND 160),
  recurrence_rule text NOT NULL CHECK (recurrence_rule IN ('weekly', 'biweekly', 'monthly')),
  monthly_rule text NOT NULL DEFAULT 'day_of_month_clamp' CHECK (monthly_rule IN ('day_of_month_clamp')),
  occurrence_count smallint NOT NULL CHECK (occurrence_count BETWEEN 2 AND 26),
  local_start_time time NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 15 AND 720),
  shift_template jsonb NOT NULL DEFAULT '[]'::jsonb,
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);

CREATE UNIQUE INDEX event_series_org_client_req_uidx
  ON public.event_series (org_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

ALTER TABLE public.events
  ADD CONSTRAINT events_series_fk
  FOREIGN KEY (series_id, org_id) REFERENCES public.event_series(id, org_id) ON DELETE SET NULL (series_id);

CREATE UNIQUE INDEX events_series_occurrence_uidx
  ON public.events (series_id, occurrence_index)
  WHERE series_id IS NOT NULL;

CREATE INDEX events_org_series_idx
  ON public.events (org_id, series_id, occurrence_index)
  WHERE series_id IS NOT NULL;
```
- **Timezone & DST Policy (enforced in `create_recurring_event_series`):** Validate `timezone` against `pg_catalog.pg_timezone_names`. Compute each occurrence date from the anchor local date + `recurrence_rule` (`monthly` uses clamp-and-restore on `day_of_month_clamp`, e.g., Jan 31 → Feb 28/29 → Mar 31), then combine with `local_start_time` at `timezone` (never by adding UTC intervals). Reject nonexistent spring-forward local wall-clock times (`400 invalid_dst_time`); pick the earlier UTC offset on fall-back ambiguous times; reject any occurrence whose `starts_at > clock_timestamp() + interval '6 months'`.

### 3.3 `public.shift_waitlist_entries` (org-staff SELECT via RLS)
```sql
CREATE TABLE public.shift_waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  person_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'promoted', 'cancelled', 'expired')),
  source_code text CHECK (source_code IS NULL OR char_length(source_code) <= 64),
  utm_source text CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  utm_medium text CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  utm_campaign text CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  referrer_person_id uuid,
  promoted_rsvp_id uuid,
  promoted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (shift_id, event_id, org_id) REFERENCES public.shifts(id, event_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (referrer_person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE SET NULL (referrer_person_id),
  FOREIGN KEY (promoted_rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE SET NULL (promoted_rsvp_id)
);

CREATE UNIQUE INDEX shift_waitlist_active_uidx
  ON public.shift_waitlist_entries (shift_id, person_id)
  WHERE status = 'waiting';

CREATE INDEX shift_waitlist_fifo_idx
  ON public.shift_waitlist_entries (shift_id, created_at ASC, id ASC)
  WHERE status = 'waiting';
```

### 3.4 `public.event_hosts` (server-only; zero client table privileges)
```sql
CREATE TABLE public.event_hosts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  person_id uuid NOT NULL,
  created_by_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  key_version smallint NOT NULL DEFAULT 1,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  walkin_count integer NOT NULL DEFAULT 0 CHECK (walkin_count >= 0 AND walkin_count <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

CREATE INDEX event_hosts_org_event_idx
  ON public.event_hosts (org_id, event_id)
  WHERE revoked_at IS NULL;
```
- `public.event_hosts` revokes ALL privileges from `PUBLIC, anon, authenticated` (server-only, matching `event_manage_tokens`).
- Raw host token derived from unique `event_hosts.id` via `deriveVersionedToken({ purpose: "host_checkin", id: hostId, ... })` in `src/lib/tokens.ts`.
- Active window enforced on EVERY host API call under row lock: `org.status = 'active'`, `event.status = 'published'`, `revoked_at IS NULL`, `expires_at > clock_timestamp()`, AND `clock_timestamp() BETWEEN (earliest_shift.starts_at - interval '24 hours') AND (latest_shift.ends_at + interval '24 hours')` (static `expires_at` capped at `created_at + interval '90 days'`).

### 3.5 Public Views, Outbox Kinds & Existing RPC Hardening
- **`public_shifts` view:** Expose `waitlist_enabled` and boolean `has_waitlist` (`EXISTS (SELECT 1 FROM public.shift_waitlist_entries w WHERE w.shift_id = s.id AND w.status = 'waiting')` — **never** expose exact `waitlist_count` publicly), gated by explicit `orgs.status = 'active'` and `events.status = 'published'` predicates while preserving `security_invoker = false` and `security_barrier = true`.
- **`public_events` view:** Expose `series_id` and `occurrence_index`.
- **`email_outbox.kind` CHECK constraint:** Add `'waitlist_joined'`, `'waitlist_promoted'`, and `'join_welcome'`.
- **Deadlock-Free Waitlist Auto-Promotion (`private.promote_waitlist_for_shift`):**
  - Wired into: `public.cancel_rsvp`, `public.change_rsvp_shifts`, `cancel_supporter_rsvp_from_portal`, `reschedule_supporter_rsvp_from_portal`, organizer RSVP cancel / shift capacity increase RPCs, `update_recurring_event_series` (on capacity increase), and `merge_supporter_people` (if merge frees a seat).
  - **Protocol (zero deadlocks, strict FIFO, no `SKIP LOCKED`):**
    1. Caller holds `FOR UPDATE` on the affected `shifts` (`ORDER BY id ASC`) and verifies `org.status = 'active'`, `event.status = 'published'`, `shift.status = 'active'`, `shift.starts_at > clock_timestamp()`, `shift.waitlist_enabled = true`.
    2. Select waiting candidates (`ORDER BY created_at ASC, id ASC`) **without row locks**, then lock canceller + candidate `people` in `people.id ASC` order, then lock relevant `rsvps`, then lock `shift_waitlist_entries` (`FOR UPDATE`) and recheck eligibility.
    3. Loop while `active_rsvp_count < shift.capacity`: if head candidate has `do_not_contact = true` or already holds an active RSVP on that shift, mark their waitlist row `'cancelled'` and continue to next FIFO entry; otherwise insert `confirmed` RSVP (using a preallocated manage token hash/ID from Node so the promoted volunteer gets a working `/rsvp/manage` link + `/app/[orgSlug]/me` access), mark waitlist row `'promoted'` (`promoted_rsvp_id`, `promoted_at = now()`), and insert `email_outbox` (`kind = 'waitlist_promoted'`, `ics_method = 'REQUEST'`).
  - **Waitlist Closure & Anti-Line-Jumping:**
    - When a shift, event, or series is cancelled (or `waitlist_enabled` is toggled `false`), FIRST mark all `waiting` entries `'cancelled'` (suppressing promotion during cancellation), then cancel RSVPs. Mark `waiting` entries `'expired'` once `starts_at <= clock_timestamp()`.
    - In `public.create_or_update_rsvp` and shift reschedule paths: if `shift.waitlist_enabled = true` and any eligible `waiting` entry exists, block direct seat-taking (`409 shift_waitlist_active`) so walk-up RSVPs cannot jump ahead of the FIFO waitlist.
- **`merge_supporter_people` (18 FKs referencing `public.people` — verified against `pg_constraint`):**
  1. Lock all `shifts` referenced by either person's active `rsvps` OR `shift_waitlist_entries` (`ORDER BY id ASC`) **before** locking `people` (`ORDER BY id ASC`).
  2. Reconcile `shift_waitlist_entries(person_id, org_id)`: if both have `waiting` on the same shift, preserve earliest `created_at` on primary (`LEAST`) and mark secondary `'cancelled'`; if surviving person already has an active RSVP on that shift, mark `'cancelled'`; otherwise repoint to primary. Repoint `promoted_rsvp_id` and `referrer_person_id` (nulling self-reference). If deduplicating active RSVPs freed a seat, run `private.promote_waitlist_for_shift`.
  3. Reconcile `event_hosts(person_id, org_id)`: **always revoke** (`revoked_at = now()`) secondary's active host tokens rather than silently transferring a live bearer credential to primary.
  4. Reconcile `next_follow_up_at` (`LEAST` of non-null timestamps) and `next_follow_up_note` (keep primary's if non-null, else secondary's).

---

## 4. Pillar Details & API Contracts

### 4.1 Recurring Events & Waitlists
- `POST /api/orgs/[orgSlug]/event-series` (`admin`/`organizer`, active org): idempotent via `client_request_id`; calls `create_recurring_event_series` to materialize 2–26 events & shifts atomically with validated IANA timezone + DST checks.
- `PATCH /api/orgs/[orgSlug]/event-series/[seriesId]` (`scope: 'future_unstarted'`, optional `include_detached: boolean = false`): locks `event_series → events (id ASC) → shifts (id ASC)`, rechecks `starts_at > clock_timestamp()` after locking, skips `series_detached_at IS NOT NULL` by default, rejects shrinking capacity below active RSVP count, promotes waitlists if capacity increased, and queues `shift_edited` ICS `SEQ+1` emails where times changed. Single-instance edits on a series event stamp `series_detached_at = now()`.
- `POST /api/orgs/[orgSlug]/event-series/[seriesId]/cancel`: locks `event_series → events (id ASC) → shifts (id ASC)`, rechecks unstarted status, marks `waiting` waitlist entries `'cancelled'` FIRST (suppressing promotion), cancels unstarted events/shifts/RSVPs, and enqueues `shift_cancelled` ICS `CANCEL` emails.
- `POST /api/public/[orgSlug]/events/[eventId]/rsvp`: when a shift is full (or has active waitlist) AND `waitlist_enabled = true` AND `join_waitlist: true`, calls `join_shift_waitlist` (same Turnstile + rate-limit + anti-enumeration posture as RSVP) and enqueues `waitlist_joined`.

### 4.2 Volunteer Host Flow (`/h/[token]`)
- `GET/POST /api/orgs/[orgSlug]/events/[eventId]/hosts` and `DELETE /api/orgs/[orgSlug]/events/[eventId]/hosts/[hostId]` (`admin`/`organizer`, active org for writes): lists assigned hosts (name, `expires_at`, `last_used_at`, `revoked_at` — never `token_hash`), mints a fresh host link (raw token returned **once** at creation), or revokes a host link.
- `GET /api/host/[token]`, `POST /api/host/[token]/check-in`, `POST /api/host/[token]/walk-in`:
  - Single transactional RPC validates `token_hash` under `FOR UPDATE` on `event_hosts` (serializing against revocation), derives `org_id` and `event_id` strictly from the host row, and enforces active org, published event, non-revoked token, and dynamic shift window (`±24h`).
  - Both `/h/[token]` page and `/api/host/[token]/*` set `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, zero third-party scripts, redacted `/h/*` logging, and dual rate limits (per `token_hash` + trusted proxy IP).
  - Roster projection excludes `'cancelled'` RSVPs and returns ONLY `{ rsvp_id, shift_id, first_name, last_name, status }`.
  - `check-in` strictly permits transitions among `'confirmed' | 'attended' | 'no_show'` (**never** reviving `'cancelled'`).
  - `walk-in` (`host_record_walkin` RPC): requires `idempotency_key`, enforces `walkin_count < 100` per host token, enforces shift `active` status and capacity, **never** overwrites or reveals an existing person's stored profile data (echoes submitted name only, sets no opt-ins, sends no email), and logs a PII-free `audit_log` entry with `host_id`.
- UI page `/h/[token]` (light-only Taro Brand Kit): mobile check-in list + "Add Walk-In" drawer + `@media print` sign-in sheet + offline SVG QR code pointing to the public event page.

### 4.3 Organizing CRM Beef-Up
- **Follow-Up Queue:**
  - `GET /api/orgs/[orgSlug]/people/follow-ups?bucket=overdue|today|upcoming|all&owner=me|unassigned|all` (`requireOrgRoleOrPlatformAdmin`; redacts `next_follow_up_note` for Platform Admin).
  - `POST /api/orgs/[orgSlug]/people/[personId]/touch` (`admin`/`organizer`, active org): calls `log_supporter_touch_with_followup` (logs `supporter_activities` + sets/clears `next_follow_up_at` & `next_follow_up_note` + PII-free audit log).
- **Engagement Ladder (single-pass set-based CTE):**
  - Canonical `last_engagement_at = GREATEST(max_attended_shift_ends_at, max_non_cancelled_rsvp_created_at, max_call_result_created_at, max_supporter_activity_occurred_at)`.
  - Strict precedence:
    1. `core_leader`: `(attended_count >= 3 OR (attended_count >= 1 AND recruited_count >= 2)) AND last_engagement_at >= now() - interval '45 days'`
    2. `lapsed`: `attended_count >= 2 AND last_engagement_at < now() - interval '21 days' AND NOT has_upcoming_confirmed_rsvp`
    3. `active`: `attended_count >= 1`
    4. `signed_up`: `rsvp_count >= 1`
    5. `new`: otherwise
  - Computed in a single set-based CTE inside `list_org_supporters` and segment evaluation (never correlated per-row subqueries).
- **Bulk Actions (`POST /api/orgs/[orgSlug]/people/bulk`):**
  - `admin`/`organizer`, active org; Zod `.strict()` payload (`1..500` `person_ids`, deduplicated).
  - `bulk_update_supporters` RPC verifies ALL `person_ids` and `owner_person_id` belong to `p_org_id` (all-or-nothing), locks target `people` (`ORDER BY id ASC`) BEFORE checking the 20-tag cap, and writes one PII-free `audit_log` entry.
- **Starter Segments (`POST /api/orgs/[orgSlug]/segments/seed-starters`):**
  - `admin`/`organizer`, active org; idempotent by `(org_id, lower(name))`.
  - Explicitly supported non-financial `filter_spec` keys (added/verified in `saved_segments` evaluator): `created_within_days`, `rsvp_status`, `attended_min`, `followup_due_within_days`, and `engagement_stage`:
    1. *New signups (last 7 days)* → `{ created_within_days: 7 }`
    2. *First-time RSVPs (not yet attended)* → `{ engagement_stage: "signed_up" }`
    3. *Recent no-shows to re-engage* → `{ rsvp_status: "no_show" }`
    4. *Core volunteers (3+ attended)* → `{ attended_min: 3 }`
    5. *Follow-ups due this week* → `{ followup_due_within_days: 7 }`

### 4.4 Evergreen `/[orgSlug]/join`, Personal Share Kit & CSV Exports
- **Evergreen Join (`POST /api/public/[orgSlug]/join`):**
  - Verifies Cloudflare Turnstile server-side (`success`, expected `hostname`, `action`; fails closed in production), honeypot field, and dual salted rate limits (trusted proxy IP + keyed hash of normalized email).
  - Strict Zod schema: `first_name`, `last_name`, `email`, optional `phone` (E.164), `ward_precinct`, `preferred_language`, `availability`, `interests`, `preferred_contact_method`, `email_updates_opt_in` (boolean; default `false`), plus `source_code`, `utm_*`, `referral_code`.
  - Calls `upsert_supporter_from_join_form` (serialized per `(org_id, lower(email))` via `pg_advisory_xact_lock`):
    - **Existing email:** **Zero mutation on `people`** (no blank-fill poisoning, no opt-out changes, no welcome email difference) and returns the identical `200 { ok: true }` response (zero email-existence oracle).
    - **Net-new email:** inserts `people` with pre-generated UUID + HMAC `unsubscribe_token_hash`, sets `broadcast_opt_out = NOT email_updates_opt_in`, resolves `referral_code` via `people.referral_code` / `person_referral_aliases` (no self-referral), and enqueues `email_outbox` (`kind = 'join_welcome'`) asynchronously.
- **Personal Share Kit (`GET /api/orgs/[orgSlug]/me` + `POST /api/orgs/[orgSlug]/me/referral-code`):**
  - Lazily provisions a unique org-scoped `people.referral_code` (8 lowercase alphanumeric chars, collision-checked across `people` and `person_referral_aliases`) via `ensure_supporter_referral_code`.
  - Returns `{ share_kit: { referral_code, hub_url, join_url, recruited_count } }` with strictly aggregate `recruited_count` (zero peer PII). Staff supporter detail adds `{ referred_by, recruited_count }`.
- **CSV Exports & Action Network Bridge:**
  - `GET /api/orgs/[orgSlug]/exports/people.csv?segment_id=...&format=standard|action_network`:
    - Strictly `requireOrgRole` (`admin` or `organizer`; **Platform Admin flat-denied `403`**).
    - Resolves `segment_id` strictly by `(id, org_id)` server-side; enforces `actor_can_access_org_financials` (`aal2`) if financial. Unsegmented exports use a fixed non-financial column allowlist.
    - Caps at 10,000 rows (`400 export_limit_exceeded`), reuses `src/lib/csv.ts` (`neutralizeCsvFormula` extended for full-width `＝＋－＠` and leading `\n`, `serializeCsv`, `buildCsvDownloadHeaders`), sets `Cache-Control: no-store`, and writes a PII-free `people.exported` `audit_log` entry.
    - **`format=action_network`:** **excludes `do_not_contact = true`** rows entirely; emits `broadcast_opt_out = true` as `email_status = 'unsubscribed'` (never `'subscribed'`).
  - `GET /api/orgs/[orgSlug]/events/[eventId]/roster.csv`: strictly `requireOrgRole` (**Platform Admin flat-denied `403`**); downloads shift attendee/waitlist roster.
  - `src/lib/people/csv-import.ts`: adds Action Network header aliases (`phone_number`/`mobile_number` → `phone`, `can2_user_id`/`uuid` → `external_system = 'action_network'` + `external_id`, `email_status = 'unsubscribed'` → `broadcast_opt_out = true`, `email_status = 'bounced'` → `bad_email = true`, never clearing existing opt-outs).

---

## 5. Stage-Gated Implementation Plan (5 Stages)

- **Stage C3b-1 — Database Migration, RPCs, Views & DB/RLS Tests:**
  - Migration `20270103000001_batch_c3b_events_crm_acquisition.sql` (schema additions, `shifts_id_event_org_uniq`, `event_series`, `shift_waitlist_entries`, `event_hosts`, `rsvps_org_person_status_idx`, updated `public_events`/`public_shifts` views, `email_outbox` kinds, updated `merge_supporter_people` for all 18 FKs, deadlock-free `private.promote_waitlist_for_shift` wired into `cancel_rsvp` / `change_rsvp_shifts` / portal / organizer / merge RPCs, single-pass set-based engagement ladder CTE, and all new `SECURITY DEFINER` RPCs).
  - Regenerate DB types (`npm run db:types`), update Stage 7 security audit counts, write DB/RLS/RPC test suite (`tests/integration/batch-c3b/stage-c3b-1-db-and-rpcs.test.ts`).
- **Stage C3b-2 — Recurring Events, Shift Waitlists & Host Check-In APIs:**
  - Series CRUD/cancel routes, waitlist join + auto-promotion outbox drain wiring (with preallocated manage token hashes), host management + `/api/host/[token]` check-in/walk-in routes (with `no-referrer`, `no-store`, log redaction, dual rate limits), waitlist email templates (`waitlist_joined`, `waitlist_promoted`), remove `waitlist|recurrence` from Stage 7's deferred-route regex (leaving `/voter-file/i`), unit + integration tests.
- **Stage C3b-3 — CRM Beef-Up, Evergreen `/join`, Share Kit & CSV Export / Action Network Bridge APIs:**
  - Follow-ups queue + `log-touch`, bulk actions, starter segments, engagement stage filter, `POST /api/public/[orgSlug]/join` (Turnstile + dual rate limit + zero-mutation anti-enumeration + welcome email), `ensure_supporter_referral_code` + Share Kit `/me` fields, `/exports/people.csv` (standard + Action Network preset reusing extended `src/lib/csv.ts`), `/roster.csv`, Action Network importer aliases, unit + integration tests.
- **Stage C3b-4 — All Batch C3b UI Surfaces:**
  - Recurring event builder & series controls, waitlist toggle/badge, Host Manager & `/h/[token]` mobile check-in + printable roster + QR code, enhanced `/[orgSlug]` public hub (filters + series grouping + `has_waitlist` badge), `/[orgSlug]/join` evergreen signup page, Follow-Up Queue + Log-Touch/Copy-to-Text drawer + Bulk Actions + Engagement badges + Starter Segments button + Recruited-By rollup, `/app/[orgSlug]/me` Personal Share Kit + SVG QR code, and CSV export buttons (People + Event Roster).
- **Stage C3b-5 — End-to-End Acceptance Suite, Full Verification Gate & Roadmap/Changelog Closeout:**
  - `tests/integration/batch-c3b/stage-c3b-5-acceptance.test.ts` covering all 4 E2E journeys (recurring series + waitlist auto-promotion on cancel, host `/h/[token]` check-in/walk-in/revocation, follow-up queue + bulk actions + engagement ladder, evergreen `/join` with Share Kit referral attribution + Action Network CSV round-trip), full solo verification gate (`db reset`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test`), and `ROADMAP.md` / `CHANGELOG.md` closeout.
