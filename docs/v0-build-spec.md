# AllPolitics V0.1 — Implementation-Ready Build Specification

**Status:** V0.1 Frozen Spec of Record (Implementation-Ready — Next Step: Stage 1 Build)  
**Target Users:** Down-ballot political campaigns and local organizations (school board, municipal, county, state legislative, neighborhood efforts) that lack VAN access or cannot justify enterprise tool pricing.  
**Architecture:** Multi-tenant cloud SaaS built specifically for local campaigns. One Next.js (App Router, TypeScript) codebase, one Vercel deployment, one Supabase Postgres database. Zero Google Workspace, Apps Script, Chrome Extension, or R Shiny dependencies.

---

## 1. V0 Scope & Boundaries

V0 delivers the single core loop local campaigns need on day one: **publish an event → share a clean link → volunteers RSVP without an account → get `.ics` calendar invites & 24h/2h email reminders → organizers check them in on a phone and export CSVs.**

### In Scope (V0.1)
- Invite-only multi-tenant orgs with URL-scoped dashboard (`/app/[orgSlug]`).
- Two org roles (`admin`, `organizer`) plus `platform_admin` (operator) with TOTP MFA (`aal2`) for `platform_admin` and `admin`.
- Public org page (`/{orgSlug}`) and event page (`/{orgSlug}/events/{eventId}`)—mobile-first, SSR, Open Graph tags, unlisted and cancelled event support, optional private street address (`address_public`).
- Multi-shift events, Duplicate Event (with DST-safe date offset), shift time edits, shift/event cancellation.
- Accountless atomic RSVP with optional hard shift capacity (*"Shift full"* when full), one consolidated confirmation email with `.ics` attachments, `/m/{token}` manage link, and `POST`-only `/unsubscribe/{token}`.
- Durable transactional email outbox + 24h/2h reminder cron (Resend + bounce/complaint suppression + `Idempotency-Key` protection).
- Mobile check-in roster (`attended` / `no_show`, bulk no-show), walk-in check-in, and one clean formula-neutralized CSV export.
- Minimal operator console (`/admin`) and guarded local demo reset/seed (`npm run db:reset:demo`).

### Explicitly Out of Scope for V0 (Deferred to Roadmap)
- Public "Host an Event" form, `host` role, and pending event approval flow.
- CSV people import.
- Automatic waitlists & FIFO promotion queues.
- 5-minute step-up TOTP re-authentication.
- Organizer group email blasts (`messages` / broadcasts).
- Recurring shift generation (`recurrence_rule`).
- SMS reminders / Twilio (`people` keeps `phone` and `sms_consent` columns so SMS can be added later without migrating `people`).
- Custom short IDs (`VOL0001`, `SH001`) and dual CSV export presets.
- Operator "Send Test Email" UI button.
- Donations/payments (orgs may paste an external `https://` `external_donate_url`), FEC filing, cross-org discovery, public org signup, native mobile apps, and voter-file storage (Phase 3 go/no-go gate).

---

## 2. Tech Stack & Cost Baseline

| Layer | Choice | Dev / Non-Commercial Pilot | First Paying Campaign / Production | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Web App & Hosting** | Next.js (App Router, TypeScript strict) on **Vercel** | \$0 (Hobby — non-commercial only) | **\$20/mo** (Pro) | Paying clients require Vercel Pro; declare 15-min job under `schedules` (`POST`) in `vercel.json` (on Pro, legacy `crons` with `GET` is also valid until Vercel's June 30, 2027 auto-migration) |
| **Database & Auth** | **Supabase** (Postgres, Auth magic links + TOTP MFA, RLS, CLI migrations) | \$0 (Free — pauses after 7d idle) | **\$25/mo** (Pro) | Separate dev & prod projects; 1 restore-from-backup drill before first live campaign (target RPO ≤ 24h daily backup, RTO ≤ 2h); all app data access via **`supabase-js`** (complex locks/batches via Postgres RPCs) |
| **Email** | **Resend** (SPF/DKIM/DMARC, `.ics` attachments, batch API, `Idempotency-Key`, bounce/complaint webhooks, **Supabase Auth Custom SMTP**) | \$0 (Free — 100/day cap) | **\$20/mo** (Pro, 50k/mo) | Configure Resend as Supabase Auth Custom SMTP **and raise Supabase Auth's default 30/hr email rate limit** |
| **DNS & Bot Protection** | **Cloudflare** (DNS + Turnstile) | \$0 | \$0 | Turnstile on RSVP and `/m/{token}` endpoints |
| **Domain** | Standard `.org` / `.com` | ~\$1/mo | ~\$1/mo | ~\$10–\$15/yr amortized |
| **Total Fixed Base** | | **~\$1/mo** (non-commercial) | **~\$66/mo** | Zero SMS costs in V0 |

**Environment Variables & Startup Check:**
- Ship `.env.example` naming and commenting every required variable: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_SECRETS_JSON` (versioned key ring e.g. `{"1":"<64-hex>"}`), `TOKEN_SECRET_CURRENT_VERSION`, `TOKEN_SECRET_MIN_VERSION`, `RATE_LIMIT_SALT`, `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `CRON_SECRET`, `ERROR_TRACKING_DSN`, `APP_BASE_URL`.
- Fail fast at startup via Zod validation listing any missing or malformed variables.

---

## 3. Brand Palette & UX Identity

Default theme uses a WCAG 2.1 AA/AAA accessible palette (overridable per org via `orgs.brand_color`):

| Role | Hex | Usage |
| :--- | :--- | :--- |
| Primary Brand Purple | `#5B3E8C` | Headers, primary buttons, active tabs (8.36:1 on white — AAA) |
| Deep Plum Hover | `#472F70` | Hover states, emphasized metrics (11.00:1 on white — AAA) |
| Canvas Cream | `#F7F5FA` | App & page canvas background |
| Surface Tint | `#EFEAF6` | Secondary surfaces, KPI tiles, callouts |
| Soft Border | `#D8CCE8` | Card borders, input outlines, dividers |
| Primary Ink | `#1B1426` | Headings and body copy (16.51:1 on Cream — AAA) |
| Muted Ink | `#544A66` | Captions, metadata, helper text (7.61:1 on Cream — AAA) |
| Sage Accent | `#2E6F5E` | Secondary accents (5.91:1 on white — AA) |

Mobile-first throughout, prioritizing large touch targets and fast name search on the shift check-in screen.

---

## 4. Tenancy, Auth, MFA & Roles

- **Roles:**
  - `platform_admin` (`platform_admins` table) — **Platform operator:** creates orgs, invites first admin, suspends/deletes orgs, resets locked-out admin MFA (audited).
  - `admin` (`memberships`) — **Campaign manager / org lead:** full org control (org settings, member invites/roles, full people CSV export, person deletion, events/shifts/check-in). Cannot remove or demote the org's last remaining `admin`.
  - `organizer` (`memberships`) — **Field staff / captains:** create/edit/duplicate/publish/cancel events and shifts, view rosters, check in attendees, add walk-ins, export shift/event roster CSV. Cannot manage `memberships`, export full org people CSV, or delete `people`.
- **Scanner-safe magic & invite links (explicit Supabase token flow):**
  - Supabase email templates send links to `/auth/confirm?token_hash={{ .TokenHash }}&type={{ .Type }}` (never a `GET` callback that auto-consumes the token).
  - `GET /auth/confirm` renders a plain confirmation page with a **`POST` "Continue to Sign In"** button (does not consume `token_hash`, immune to SafeLinks/Mimecast prefetching).
  - `POST /auth/confirm` calls `supabase.auth.verifyOtp({ token_hash, type })` server-side and redirects to `/app` or MFA setup.
  - Public login calls `signInWithOtp` with `shouldCreateUser: false`. Invites check for existing `auth.users` by email first; if already registered, add the `memberships` row directly and email a login link.
- **MFA (TOTP `aal2`):** Required for `platform_admin` and org `admin` across **all** admin/operator actions (org settings, membership changes, full people exports, person deletion, org suspension/deletion, operator console, MFA resets). Enforced inside `private.user_org_role()` and API guards. Operator MFA resets write an `audit_log` entry and verify at least one active admin remains accessible.
- **URL-scoped dashboard:** `/app/[orgSlug]/...` (never a global active-org cookie).
- **Org suspension:** `orgs.status = 'suspended'` returns `404` on public pages (`/{orgSlug}/...`) and makes the dashboard strictly read-only (admins may still export their org's data while suspended).

---

## 5. V0.1 Postgres Data Model (16 Tables)

All migrations live in `supabase/migrations/` (Supabase CLI). Every tenant-to-tenant FK uses a composite `(id, org_id)` (or `(shift_id, event_id, org_id)`) constraint. Intentional global tables: `platform_admins`, `email_suppressions`, `rate_limits`.

### Validation, Sanitization & Versioned HMAC Tokens
- **URLs (`orgs.logo_url`, `orgs.external_donate_url`, `event_private_details.join_url`):** Zod + DB `CHECK (col IS NULL OR col ~ '^https://')`.
- **Brand color & timezone:** `brand_color` via Zod + DB `CHECK (brand_color ~ '^#[0-9A-Fa-f]{6}$')`; `timezone` via Zod (`Intl.supportedValuesOf('timeZone')`) + DB `BEFORE INSERT OR UPDATE` trigger checking `pg_timezone_names`.
- **Location rules:** `in_person` requires `address_text`; `virtual` requires `join_url`; `hybrid` requires both. `events.address_public` (default `true`) controls whether `address_text` appears in `public_events` or is withheld until RSVP confirmation / `/m/{token}` (like `join_url`).
- **Markdown (`events.description`):** Rendered via `remark` + `rehype-sanitize` (zero raw HTML, only `https:`/`mailto:` links with `rel="noopener noreferrer"`).
- **Log & error PII scrubbing:** Structured logger and error-tracker `beforeSend` scrub emails, phones, and `/m/` or `/unsubscribe/` tokens.
- **Versioned HMAC token derivation (computed in Node, passed into RPCs):**
  - Because `TOKEN_SECRETS_JSON` lives in the app (not SQL), server routes and seed scripts pre-generate `person_id` (used only on insert; existing people keep their ID) and `manage_token_id`, compute raw tokens as `base64url(HMAC-SHA256(secret[key_version], "{purpose}|{key_version}|{row_id}"))`, and pass the `SHA-256` hex hash + `key_version` into the RPC.
  - Tokens with `key_version < TOKEN_SECRET_MIN_VERSION` are rejected immediately (compromised-key revocation), while older versions `>= MIN_VERSION` continue working seamlessly during planned rotation.
  - **Dynamic manage-link expiry:** Never rely on a stale stored timestamp—verify expiry dynamically against `MAX(shifts.ends_at) + interval '72 hours'` for that `event_id` (so moving or adding shifts automatically extends existing manage links). Reminders rebuild `/m/{token}` from the **latest** `event_manage_tokens` row for `(event_id, person_id)`.

### Tables

1. **`orgs`**
   - `id uuid PK default gen_random_uuid()`, `name text not null`, `slug text unique not null`, `logo_url text check (logo_url is null or logo_url ~ '^https://')`, `brand_color text not null default '#5B3E8C' check (brand_color ~ '^#[0-9A-Fa-f]{6}$')`, `timezone text not null` (validated via trigger), `external_donate_url text check (external_donate_url is null or external_donate_url ~ '^https://')`, `status text not null default 'active' check (status in ('active','suspended'))`, `suspended_at timestamptz`, `is_demo boolean not null default false`, `created_at timestamptz not null default now()`.
   - `CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$')`
   - `CHECK (slug NOT IN ('admin','app','api','auth','login','logout','m','manage','unsubscribe','health','webhooks','events','public','static','assets','_next','robots','sitemap'))`

2. **`org_private_settings`**
   - `org_id uuid PK references orgs(id) on delete cascade`, `contact_email text not null`, `updated_at timestamptz not null default now()`.

3. **`platform_admins`** *(global)*
   - `user_id uuid PK references auth.users(id) on delete cascade`, `created_at timestamptz not null default now()`.

4. **`memberships`**
   - `id uuid PK default gen_random_uuid()`, `user_id uuid not null references auth.users(id) on delete cascade`, `org_id uuid not null references orgs(id) on delete cascade`, `role text not null check (role in ('admin','organizer'))`, `created_at timestamptz not null default now()`.
   - `UNIQUE (user_id, org_id)`.

5. **`events`**
   - `id uuid PK default gen_random_uuid()`, `org_id uuid not null references orgs(id) on delete cascade`, `created_by uuid references auth.users(id) on delete set null`, `title text not null`, `description text not null default ''` (markdown), `event_type text not null check (event_type in ('canvass','phonebank','meeting','training','fundraiser','other'))`, `location_type text not null check (location_type in ('in_person','virtual','hybrid'))`, `address_text text`, `address_public boolean not null default true`, `visibility text not null default 'public' check (visibility in ('public','unlisted'))`, `status text not null check (status in ('draft','published','cancelled'))`, `host_name text`, `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`.
   - `UNIQUE (id, org_id)`.

6. **`event_private_details`**
   - `event_id uuid PK`, `org_id uuid not null`, `join_url text check (join_url is null or join_url ~ '^https://')`, `updated_at timestamptz not null default now()`.
   - Composite FK `(event_id, org_id) references events(id, org_id) on delete cascade`.

7. **`shifts`**
   - `id uuid PK default gen_random_uuid()`, `event_id uuid not null`, `org_id uuid not null`, `starts_at timestamptz not null`, `ends_at timestamptz not null check (ends_at > starts_at)`, `capacity integer check (capacity is null or capacity > 0)`, `status text not null default 'active' check (status in ('active','cancelled'))`, `sequence integer not null default 0`, `created_at timestamptz not null default now()`.
   - Composite FK `(event_id, org_id) references events(id, org_id) on delete cascade`.
   - `UNIQUE (id, org_id)` and `UNIQUE (id, event_id, org_id)`.

8. **`people`** *(volunteers/supporters who RSVP'd or walked in — RSVP does NOT imply marketing consent)*
   - `id uuid PK`, `org_id uuid not null references orgs(id) on delete cascade`, `first_name text not null`, `last_name text not null`, `email text not null check (email = lower(email))`, `phone text` (optional E.164 for day-of organizer phone outreach), `reminders_opt_out boolean not null default false`, `sms_consent boolean not null default false` *(schema-only in V0)*, `unsubscribe_key_version smallint not null default 1`, `unsubscribe_token_hash text not null unique`, `created_at timestamptz not null default now()`.
   - `CREATE UNIQUE INDEX people_org_email_idx ON people (org_id, lower(email));`
   - `UNIQUE (id, org_id)`.

9. **`email_suppressions`** *(global Resend hard-bounce / complaint registry — blocks ALL email)*
   - `email text PK check (email = lower(email))`, `reason text not null check (reason in ('hard_bounce','complaint'))`, `suppressed_at timestamptz not null default now()`.

10. **`rsvps`**
    - `id uuid PK default gen_random_uuid()`, `org_id uuid not null`, `event_id uuid not null`, `shift_id uuid not null`, `person_id uuid not null`, `status text not null check (status in ('confirmed','cancelled','attended','no_show'))`, `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`.
    - Composite FKs: `(shift_id, event_id, org_id) references shifts(id, event_id, org_id) on delete cascade` and `(person_id, org_id) references people(id, org_id) on delete cascade`.
    - `UNIQUE (id, org_id)`.
    - `CREATE UNIQUE INDEX rsvps_active_shift_person_idx ON rsvps (shift_id, person_id) WHERE status <> 'cancelled';`

11. **`event_manage_tokens`** *(multiple active tokens allowed per `(event_id, person_id)`; expiry computed dynamically from event's last shift)*
    - `id uuid PK`, `org_id uuid not null`, `event_id uuid not null`, `person_id uuid not null`, `key_version smallint not null default 1`, `token_hash text not null unique`, `created_at timestamptz not null default now()`.
    - Composite FKs to `events(id, org_id)` and `people(id, org_id)` (`on delete cascade`).

12. **`email_outbox`** *(durable queue for confirmations, changes, shift-time edits, and event/shift cancellations — written inside the same DB transaction as the mutation)*
    - `id uuid PK default gen_random_uuid()`, `org_id uuid not null references orgs(id) on delete cascade`, `person_id uuid not null`, `event_id uuid not null`, `kind text not null check (kind in ('confirm','confirm_resend','rsvp_changed','rsvp_cancelled','shift_changed','shift_cancelled','event_cancelled'))`, `payload jsonb not null` (shift IDs, manage_token_id, `.ics` metadata), `status text not null default 'pending' check (status in ('pending','claimed','sent','failed','unknown'))`, `attempt_count smallint not null default 0`, `claim_expires_at timestamptz`, `provider_message_id text`, `last_error text`, `created_at timestamptz not null default now()`, `sent_at timestamptz`.
    - Composite FKs to `people(id, org_id)` and `events(id, org_id)` (`on delete cascade`).

13. **`reminder_sends`** *(24h & 2h scheduled reminders with claim leases and Resend `Idempotency-Key` protection)*
    - `id uuid PK default gen_random_uuid()`, `org_id uuid not null`, `rsvp_id uuid not null`, `shift_starts_at timestamptz not null`, `channel text not null check (channel in ('email'))`, `kind text not null check (kind in ('24h','2h'))`, `status text not null default 'claimed' check (status in ('claimed','sent','failed','unknown'))`, `attempt_count smallint not null default 1`, `claim_expires_at timestamptz not null`, `provider_message_id text`, `last_error text`, `claimed_at timestamptz not null default now()`, `sent_at timestamptz`.
    - Composite FK `(rsvp_id, org_id) references rsvps(id, org_id) on delete cascade`.
    - `UNIQUE (rsvp_id, shift_starts_at, channel, kind)`.

14. **`notification_log`** *(append-only delivery log across all sent emails)*
    - `id uuid PK default gen_random_uuid()`, `org_id uuid not null references orgs(id) on delete cascade`, `rsvp_id uuid`, `channel text not null check (channel in ('email'))`, `kind text not null check (kind in ('confirm','confirm_resend','rsvp_changed','rsvp_cancelled','shift_changed','shift_cancelled','event_cancelled','24h','2h'))`, `provider_message_id text`, `sent_at timestamptz not null default now()`.
    - Composite FK `(rsvp_id, org_id) references rsvps(id, org_id) on delete set null (rsvp_id)` *(Postgres 15 column-scoped `SET NULL` so `org_id` is never nulled)*.

15. **`rate_limits`** *(global; pruned every 15 min by cron)*
    - `key text PK`, `count integer not null`, `window_expires_at timestamptz not null`.

16. **`audit_log`** *(writes only in V0; no viewer UI; survives org deletion with `org_id = NULL`)*
    - `id uuid PK default gen_random_uuid()`, `org_id uuid references orgs(id) on delete set null`, `actor_user_id uuid`, `action text not null`, `target_type text not null`, `target_id uuid`, `metadata jsonb not null default '{}'`, `created_at timestamptz not null default now()`.

### Required Performance Indexes
- `CREATE INDEX shifts_event_starts_idx ON shifts (event_id, starts_at);`
- `CREATE INDEX rsvps_shift_status_idx ON rsvps (shift_id, status);`
- `CREATE INDEX events_org_status_vis_idx ON events (org_id, status, visibility);`
- `memberships(user_id, org_id)` (via `UNIQUE`).
- `CREATE INDEX shifts_active_starts_idx ON shifts (starts_at) WHERE status = 'active';`
- `CREATE INDEX rsvps_confirmed_shift_idx ON rsvps (shift_id) WHERE status = 'confirmed';`
- `CREATE INDEX email_outbox_pending_idx ON email_outbox (status, claim_expires_at, created_at) WHERE status IN ('pending','claimed','failed');`
- `CREATE INDEX event_manage_tokens_event_person_idx ON event_manage_tokens (event_id, person_id, created_at DESC);`

### Explicit SQL Grants, Public Views & RLS Matrix
1. **Default privileges revoked:** `REVOKE ALL ON ALL TABLES, SEQUENCES, FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;` and `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES, SEQUENCES, FUNCTIONS FROM PUBLIC, anon, authenticated;`. Grant `USAGE ON SCHEMA public` to `anon, authenticated`.
2. **Enable RLS on all 16 tables** (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`).
3. **Public views (`security_invoker = false`, `security_barrier = true`) — the ONLY objects `anon` can `SELECT`:**
   - `public_orgs`: `id, name, slug, logo_url, brand_color, timezone, external_donate_url` where `status = 'active'` *(excludes `is_demo`, `status`, `suspended_at`, `contact_email`)*.
   - `public_events`: `id, org_id, title, description, event_type, location_type, CASE WHEN address_public THEN address_text ELSE NULL END AS address_text, address_public, host_name, created_at` where `status = 'published' AND visibility = 'public'` and parent org is `active` *(excludes `created_by`, `join_url`, private addresses)*.
   - `public_shifts`: `s.id, s.event_id, s.org_id, s.starts_at, s.ends_at, s.capacity, s.status, (SELECT count(*)::int FROM rsvps r WHERE r.shift_id = s.id AND r.status IN ('confirmed','attended','no_show')) AS taken_spots` for shifts of `public_events`.
   - `GRANT SELECT ON public_orgs, public_events, public_shifts TO anon, authenticated;`
4. **Non-recursive RLS helpers (in non-exposed `private` schema):**
   - `private.is_platform_admin() RETURNS boolean` (`SECURITY DEFINER SET search_path = pg_catalog, public`, requires `auth.jwt() ->> 'aal' = 'aal2'`).
   - `private.user_org_role(p_org_id uuid) RETURNS text` (`SECURITY DEFINER SET search_path = pg_catalog, public`; returns `'admin'` **only** if `memberships.role = 'admin'` AND `auth.jwt() ->> 'aal' = 'aal2'`; returns `'organizer'` if `memberships.role = 'organizer'`; else `NULL`).
   - `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated;`
5. **Authenticated RLS policy matrix (`SELECT` ONLY — ALL writes go through server API routes + `service_role` RPCs):**

| Table | `anon` | `organizer` (`SELECT`) | `admin` AAL2 (`SELECT`) | `platform_admin` AAL2 (`SELECT`) | Writes |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `public_orgs`, `public_events`, `public_shifts` | `S` | `S` | `S` | `S` | — |
| `orgs`, `org_private_settings`, `events`, `event_private_details`, `shifts`, `people`, `rsvps`, `memberships` | — | Own org | Own org | All | **Server API + `service_role` only** |
| `platform_admins`, `event_manage_tokens`, `email_outbox`, `reminder_sends`, `notification_log`, `email_suppressions`, `rate_limits`, `audit_log` | — | — | — | Server API only | **Server API + `service_role` only** |

- **Cancelled & unlisted event pages (`/{orgSlug}/events/{eventId}`):** Server component queries via `service_role` checking `orgs.status = 'active'` and `events.status IN ('published','cancelled')` (both `public` and `unlisted`, with `noindex` on unlisted). `draft` events always return `404`. Masks `address_text` when `address_public = false` and always hides `join_url`.
- **Defense-in-depth triggers:**
  - `BEFORE INSERT OR UPDATE ON orgs`: validates `timezone` in `pg_timezone_names`.
  - `BEFORE UPDATE OR DELETE ON memberships`: prevents removing or demoting an org's last remaining `admin` (unless cascading from org delete).

---

## 6. Concurrency-Safe RPC Contract & Server Endpoints

### Security Standard
- Every server-only `SECURITY DEFINER` function in `public` sets `SET search_path = pg_catalog, public`, revokes `EXECUTE` from `PUBLIC, anon, authenticated`, grants `EXECUTE` to `service_role`, **and independently re-verifies org, event, shift, and status invariants inside the SQL function** (never relying solely on the Next.js route).
- Every authenticated API route verifies: (1) `supabase.auth.getUser()`, (2) `aal2` MFA for `admin`/`platform_admin` routes, (3) authoritative `org_id` resolved from DB, (4) required `memberships.role`, (5) `orgs.status = 'active'` on mutations (admins on suspended orgs may still export data), and (6) `audit_log` writes on exports, person/org deletions, suspensions, MFA resets, and role changes.
- Public endpoints verify Cloudflare Turnstile + atomic salted-hash rate limits (`10/15min` per IP, `5/15min` per `(org, email)` on RSVP; `20/15min` per IP on `/m/`).

### Core RPCs
1. **`check_and_increment_rate_limit(p_key, p_limit, p_window_seconds) → boolean`** — Atomic upsert on `rate_limits`.
2. **`create_or_update_rsvp(p_org_id, p_event_id, p_person_id, p_unsub_hash, p_unsub_key_ver, p_manage_token_id, p_manage_hash, p_manage_key_ver, p_person_input, p_shift_ids[])`**
   - **All-or-nothing:** rejects empty arrays, duplicate shift IDs, shifts not belonging to `(p_event_id, p_org_id)`, `cancelled` shifts, ended shifts, or inactive org/event.
   - Safe `people` upsert: inserts with app-generated `p_person_id` & `p_unsub_hash` if new; on existing `(org_id, lower(email))`, keeps existing `id` and **never overwrites** `first_name`, `last_name`, non-null `phone`, `reminders_opt_out`, or `sms_consent`.
   - Locks `shifts` in sorted `id` order (`FOR UPDATE`): counts taken spots as **`status IN ('confirmed','attended','no_show')`**.
   - **Full-shift anti-enumeration:** if any requested shift is full (`taken >= capacity`), rejects the entire RSVP with `shift_full` (existing signups stay unchanged); if the caller already had an active RSVP on that shift, still enqueues a `confirm_resend` row in `email_outbox` without revealing existence in the HTTP response.
   - Inserts `confirmed` RSVPs, inserts `event_manage_tokens`, and enqueues **one consolidated `confirm` (or `confirm_resend`) row in `email_outbox`** in the same transaction. API immediately attempts to drain that outbox row; if Resend fails/times out, the 15-min cron retries it automatically.
3. **`cancel_rsvp(p_manage_token_hash, p_min_key_ver, p_shift_id)`** & **`change_rsvp_shifts(p_manage_token_hash, p_min_key_ver, p_target_shift_ids[])`**
   - Verifies token hash, `key_version >= p_min_key_ver`, and dynamic expiry (`now() <= MAX(shifts.ends_at) + interval '72 hours'`).
   - All-or-nothing capacity check (`confirmed + attended + no_show`), updates RSVPs, and enqueues one consolidated `rsvp_cancelled` or `rsvp_changed` row in `email_outbox` inside the transaction.
4. **`record_walk_in(p_org_id, p_event_id, p_shift_id, p_person_id, p_unsub_hash, p_unsub_key_ver, p_person_input)`** *(authenticated `organizer`/`admin`)*
   - Verifies org/event/shift ownership and `shifts.status = 'active'` (cannot check in on a `cancelled` shift).
   - Bypasses capacity; safely upserts `people`; if an active RSVP (`confirmed`/`no_show`) already exists for `(shift_id, person_id)`, **updates it to `attended`** rather than inserting a duplicate.
5. **`cancel_event(p_org_id, p_event_id)`**, **`cancel_shift(p_org_id, p_shift_id)`**, & **`update_shift_times(p_org_id, p_shift_id, p_starts_at, p_ends_at)`** *(authenticated `organizer`/`admin`)*
   - `cancel_event` / `cancel_shift`: marks event/shift `cancelled`, enqueues `event_cancelled` / `shift_cancelled` rows in `email_outbox` for every future `confirmed` RSVP, and transitions those future `confirmed` RSVPs to `cancelled` (**preserving past `attended`/`no_show` records** for accurate attendance metrics and rosters).
   - `update_shift_times`: updates times, increments `shifts.sequence`, and enqueues `shift_changed` rows in `email_outbox` for all `confirmed` RSVPs.
6. **`duplicate_event(p_org_id, p_event_id, p_actor_id, p_new_shifts jsonb)`** *(authenticated `organizer`/`admin`)*
   - Copies event, `event_private_details`, and DST-shifted active shifts into a new `draft` event atomically.
7. **`claim_outbox_batch(p_batch_size int)`** & **`claim_due_reminders(p_batch_size int)`** *(called by 15-min cron)*
   - Uses `FOR UPDATE SKIP LOCKED` with a **5-minute `claim_expires_at` lease** and reclaims `failed` rows (plus stale `claimed` rows whose lease expired before provider submission) up to **3 total attempts** (initial + 2 retries).

---

## 7. Automated Emails, `.ics`, Webhooks & CSV Export

### Email Rules & Preference Matrix
| Email Type | Blocked by `reminders_opt_out`? | Blocked by `email_suppressions`? | Delivery Path | `.ics` Attached? |
| :--- | :---: | :---: | :--- | :---: |
| Confirmation / resend / change / shift edit / cancel | **No** | **Yes** | `email_outbox` → individual throttled `emails.send` | **Yes** (1 per shift) |
| 24h & 2h shift reminders | **Yes** | **Yes** | `reminder_sends` → `resend.batch.send` (chunks ≤100) | **No** |

- **`.ics` stability:** Every `.ics` attachment uses deterministic `UID: {shift_id}@{APP_DOMAIN}`, current `shifts.sequence` as `SEQUENCE`, and `METHOD:REQUEST` (confirm/update) or `METHOD:CANCEL` (cancel).
- **Idempotency & crash recovery:** Every Resend call passes `Idempotency-Key` (`outbox-{id}` or `reminder-{id}`). If a worker crashes after calling Resend and before updating Postgres, the retry uses the same `Idempotency-Key` so Resend deduplicates instead of double-sending; if a timeout returns an indeterminate error and exceeds 3 attempts, mark `status = 'unknown'` and alert error tracking.
- **15-min Scheduled Job (`POST /api/cron/reminders`, `Authorization: Bearer $CRON_SECRET`):**
  1. Prunes expired `rate_limits`.
  2. Drains `email_outbox` (`claim_outbox_batch`) via throttled individual `emails.send` (with `.ics`).
  3. Claims due 24h (`22h–24h15m`) and 2h (`45m–2h15m`) reminders (`claim_due_reminders`) for `confirmed` RSVPs on active shifts/events/orgs (`reminders_opt_out = false`, not in `email_suppressions`), rebuilds `/m/{token}` (latest token row) and `/unsubscribe/{token}` via HMAC, and sends via `resend.batch.send` (chunks ≤100).
- **Headers & Token Routes:** `/m/{token}` and `/unsubscribe/{token}` return `Referrer-Policy: no-referrer` and zero third-party scripts. `GET /unsubscribe/{token}` changes nothing; `POST /unsubscribe/{token}` (including RFC 8058 one-click) sets `reminders_opt_out = true`.
- **Resend Webhook (`POST /api/webhooks/resend`):** Signature-validated; `email.bounced` (hard bounce) or `email.complained` upserts into `email_suppressions`.

### CSV Export
- Per-shift/per-event roster CSV (`organizer`/`admin`) and full org people + RSVPs CSV (`admin`, allowed even if org is suspended, logged to `audit_log`).
- Formula neutralization prefixes strings starting with `=`, `+`, `-`, `@`, `\t`, `\r`, or leading whitespace before those characters with `'`, **exempting validated E.164 phone numbers (`^\+[1-9]\d{6,14}$`)** (tested in Excel/Sheets).

---

## 8. Developer Workflow, CI & Seed Data

- **`npm run db:reset:demo`:** Resets local Supabase DB, applies migrations, and seeds one demo org (`is_demo = true`), one admin user, three published events, and synthetic people/RSVPs across `confirmed`, `attended`, and `no_show` using `@example.com` addresses (pre-computing HMAC hashes in Node). Refuses to run if `NODE_ENV === 'production'` or target URL is not localhost.
- **CI typecheck:** Runs `supabase gen types typescript` and fails CI on drift or `tsc --noEmit` errors.
- **Pre-launch operational readiness:** Separate dev/prod Supabase projects, 1 restore-from-backup drill (RPO ≤ 24h, RTO ≤ 2h), and production alerts on cron failures, webhook failures, and repeated server errors.

---

## 9. Roadmap Note (Explicitly Not Built in V0)
- Public "Host an Event" form, `host` role, and approval flow; CSV people import; waitlists & FIFO promotion; organizer broadcasts; transactional SMS reminders (Twilio); recurring shift generation; 5-min step-up TOTP re-auth; operator test-send UI; "view as org" support mode; ISR caching; printable rosters/QR codes; onboarding checklist; duplicate people merge; device RSVP prefill; add-to-calendar buttons; offline check-in queue; dependency vulnerability scanning.
- Phase 2 (Win Plan, Field Log, mobile calling/scripts, PII-safe AI helpers) and Phase 3 (Dept. of Elections voter file → turf packets → events, subject to go/no-go gate).

---

## 10. Staged V0 Build Order

Build sequentially; do not advance until each stage's automated tests pass:
1. **Stage 1 — Repo, Env & Schema/RLS:** Next.js setup, `.env.example` + Zod startup check, Supabase CLI migrations (16 tables, composite FKs, `private` RLS helpers, `public_*` views with `security_barrier` + `taken_spots`, grants, triggers), `npm run db:reset:demo`, CI typegen check.
2. **Stage 2 — Auth, MFA & Operator Console:** Scanner-safe `GET`/`POST /auth/confirm` (`verifyOtp`), existing-user invites, TOTP MFA (`aal2`), `/admin` org CRUD + suspension + delete + audited MFA reset.
3. **Stage 3 — Events & Shifts:** Dashboard CRUD, `duplicate_event` RPC (DST-safe offset), `update_shift_times`, `cancel_shift`, `cancel_event`, `address_public` toggle.
4. **Stage 4 — Public Pages & RSVP RPCs:** `/{orgSlug}`, `/{orgSlug}/events/{eventId}` (published, unlisted, and cancelled), `/m/{token}`, `/unsubscribe/{token}`, Turnstile + rate limits, `create_or_update_rsvp`, `cancel_rsvp`, `change_rsvp_shifts`.
5. **Stage 5 — Outbox, `.ics`, Webhooks & Reminder Cron:** `email_outbox` drain, `.ics` (`UID`/`SEQUENCE`/`METHOD`), Resend `Idempotency-Key` + batch sends for 24h/2h reminders, versioned HMAC token rebuild, Resend bounce/complaint webhook, Vercel Schedules 15-min cron (`claim_outbox_batch` + `claim_due_reminders`).
6. **Stage 6 — Mobile Check-in, Walk-ins & CSV Export:** Mobile roster UI, `record_walk_in` RPC, attendance + bulk no-show, E.164-safe CSV export.
7. **Stage 7 — Full Acceptance & Security Suite:** Verify all 12 acceptance tests below.

---

## 11. V0.1 Acceptance Tests

1. **Org provisioning, MFA & reserved slugs:** Operator (`aal2`) creates an org (hex `brand_color` & IANA `timezone` validated by DB) and invites an admin (including an already-registered email) via Resend custom SMTP; reserved slugs rejected; `GET /auth/confirm` does not consume token (scanner-safe) and `POST /auth/confirm` signs in; admin enrolls TOTP MFA (`aal2`) before admin actions; operator MFA reset writes `audit_log`; removing/demoting last admin fails at trigger.
2. **Events, duplicate, sanitization & DST:** Organizer creates a multi-shift event across a DST boundary; `javascript:` URLs rejected and markdown `<script>` stripped; `duplicate_event` with +7 day offset creates a draft with DST-accurate shifted times.
3. **Multi-shift RSVP, consolidated email, HMAC key rotation & headers:** Visitor RSVPs for two shifts without an account and receives **one** confirmation email with two `.ics` attachments (`UID`/`SEQUENCE`/`METHOD:REQUEST`) and **one** `/m/{token}` link; second RSVP preserves earlier link; `/m/{token}` and `/unsubscribe/{token}` return `Referrer-Policy: no-referrer` and zero third-party scripts; existing links keep working during key rotation and fail when `key_version < MIN_VERSION` or after dynamic event expiry.
4. **Capacity (`confirmed+attended+no_show`), all-or-nothing & anti-enumeration:** With `capacity = 1`, checking in volunteer #1 (`attended`) keeps the shift full; concurrent RSVPs never overbook; a full shift returns identical `shift_full` response to both new and existing emails (while re-sending confirmation to the existing person); a multi-shift RSVP with one full shift fails atomically with zero partial mutations; duplicate RSVP never overwrites `attended`/`no_show`, `phone`, or `reminders_opt_out`.
5. **Private location & cancelled event visibility:** With `address_public = false`, `address_text` and `join_url` never appear in `public_events` or anonymous page HTML and appear only post-RSVP; a previously published cancelled event renders its cancelled notice while `draft` events return `404`.
6. **POST unsubscribe & bounce suppression:** `GET /unsubscribe/{token}` changes nothing; `POST /unsubscribe/{token}` (including RFC 8058 one-click) sets `reminders_opt_out = true` (stopping 24h/2h reminders while still allowing confirmations/cancellations); Resend `email.bounced`/`email.complained` webhooks populate `email_suppressions` and block all mail.
7. **Durable outbox & confirmation failure recovery:** RSVP commits and writes `email_outbox`; simulated Resend failure on immediate send leaves the row retryable and the cron delivers it with `Idempotency-Key` without duplicating the RSVP or email.
8. **Batch reminders, `SKIP LOCKED` & crash recovery:** Vercel Schedules cron calls `claim_due_reminders` (`FOR UPDATE SKIP LOCKED` + 5-min lease), sends attachment-free 24h/2h emails via Resend batch API with `Idempotency-Key`, reclaims `failed` rows up to 3 total attempts inside the due window, and handles post-claim crashes without duplicate sends.
9. **Check-in, walk-in & CSV export:** Organizer marks attendance, bulk-marks remaining `no_show`, records a walk-in via `record_walk_in` (bypasses capacity, updates existing `confirmed` RSVP to `attended` without duplicating, rejects `cancelled` shifts), and exports a formula-neutralized CSV that preserves `+1` E.164 phone numbers cleanly.
10. **Event/shift cancellation lifecycle & time edits:** `cancel_event` / `cancel_shift` transitions future `confirmed` RSVPs to `cancelled` (preserving past `attended`/`no_show`), queues `METHOD:CANCEL` `.ics` emails in `email_outbox`, and excludes them from reminders and active counts; `update_shift_times` increments `sequence`, extends dynamic manage-link expiry, and queues updated `.ics` emails.
11. **Tenant, composite FK, view & RPC security:** Cross-tenant inserts fail at composite FKs; `anon` reads only `public_orgs`/`public_events`/`public_shifts` (with `taken_spots`, zero private columns) and fails to read all 16 underlying tables; `authenticated` has `SELECT`-only RLS (org-scoped, `aal2` for admins) and cannot directly write any table or invoke `SECURITY DEFINER` RPCs; privileged API routes reject cross-org/wrong-role/suspended-org mutations; logs/errors scrub emails, phones, and tokens.
12. **Admin controls, audit trail & demo reset:** `admin` exports full people CSV (works even when suspended) and deletes a person (both write `audit_log`; composite FK `SET NULL (rsvp_id)` preserves `org_id` in `notification_log`); suspending an org returns `404` publicly and enforces read-only; `npm run db:reset:demo` resets local dev cleanly (`@example.com`) and refuses to run against production.
