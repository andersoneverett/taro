# Batch C3c Build Spec — Free-Beta Essentials, Built-In Docs, Subdomains, Smoke-Test Fixes & Pizzazz

- **Status:** v1.0 Frozen — Hardened via Blind Model Council Round 7
- **Target Branch / Baseline:** Built on `main` after Batch C3b (`16` migrations, `41` public tables, `92` `SECURITY DEFINER` RPCs, `83` test files / `321` tests, Node.js 24 CI)
- **Next Migration:** `supabase/migrations/20270104000001_batch_c3c_beta_essentials.sql`
- **Source Inputs:** Locked Batch C finish line + Everett's 2026-12-29 local walkthrough + `taro-smoke-test-notes-2026-12-29.md` + Blind Model Council Round 7 (Models 1, 2, 3)
- **Cost & Monetization Constraint:** **\$0 incremental SaaS cost.** No Stripe, no pricing gate, no SMS/Twilio, no paid third-party APIs. Required free-tier accounts for public beta: Vercel Hobby, Supabase Free (with scheduled encrypted off-site backups), Resend Free (100/day, 3,000/mo global limit), Cloudflare Turnstile Free, Sentry Developer Free, plus a custom domain (~10–12 USD/yr).

---

## 1. Scope & Explicit Non-Goals

### In Scope (5 Pillars — Complete Open-Beta Readiness)
1. **Pillar 1 — Self-Serve Beta Onboarding, Workspace Lifecycle & Ops Safety:**
   - **Verified Self-Serve Campaign Signup:** 2-column open-beta signup (`/request-access` → `/get-started` UX) with Cloudflare Turnstile, numeric IP + hashed-email rate limits, global daily signup ceiling + kill switch, honeypot, username-style no-dash handle preview, `org_type`, and `team_size`. **Never creates admin membership until email ownership is verified** via Supabase Auth confirmation (`pending_org_signups` + `provision_self_serve_workspace` bound strictly to `auth.uid()`).
   - **Safe Deletable Sample Workspace Data:** `is_sample` rows seeded inside new orgs; **triggers permanently flip `is_sample = false`** whenever a record is edited or receives any real reference (RSVP, activity, call, host, etc.); public actions/sends/Win Plan/broadcast audiences exclude `is_sample = true` by default; `clear_workspace_sample_data` deletes **only untouched sample rows** under org lock and reports what was kept.
   - **Global + Per-Org Fair-Use Email Quota Ledger:** Durable `email_quota_reservations` ledger keyed per outbox row (`reserved` / `sent` / `released`, UTC calendar windows) protecting a **global daily budget below 100/day** (e.g., global cap `95/day`, protected transactional reserve `35/day`, broadcast pool `60/day`; probationary new-org cap **`10` broadcast emails/day** until manually approved for higher limits). Unknown provider outcomes remain charged.
   - **Unified Workspace Lifecycle (`active` | `paused` | `suspended` | `deleted`):** One canonical lifecycle predicate enforced across views, token checks, APIs, AND the outbox drain right before every send. Pausing/deleting atomically cancels queued broadcasts/outbox rows and revokes host tokens while keeping **unsubscribe** and **RSVP-cancel** links working. Resuming never re-sends stale mail.
   - **Verified Team Invites** end-to-end (counting against quota).
   - **Full Workspace Export (no 10k truncation; manifest of tables + counts; secrets excluded; single-snapshot; short-lived auth)** + **Delete (admin `aal2`, fresh typed slug, 30-day soft-delete retention before hard purge)**.
   - **Real `/contact` & "Report a problem" channel** (Turnstile, length/rate limits, fixed operator recipient, server-derived `user_id`/`org_id`, plain-text escaped email, retention policy; fixes `/privacy` link currently pointing to `/request-access`).
   - **Final `/privacy` & `/terms`**, **Sentry (`ERROR_TRACKING_DSN`) PII-scrubbed verification** (stripping token paths, queries, bodies, cookies), **scheduled off-site backup + Storage copy + restore drill** (with opt-out/deletion replay before resuming mail), and **built-in Markdown `/docs`** (`content/docs/*.md`, zero Notion).

2. **Pillar 2 — Routing, Subdomains, Split Auth & Multi-Campaign Volunteer `/me`:**
   - **Public Subdomain Routing (`src/proxy.ts`):** Parse the platform-trusted `Host` header strictly against the exact configured base domain (reject unexpected ports, trailing dots, malformed hosts, and never trust unverified `X-Forwarded-Host`). Require **exactly one lowercase DNS label** (`3–63` chars, no `xn--`, not in reserved list). Rewrite **only allowlisted public pages and public APIs**; keep organizer auth & `/app/[orgSlug]` strictly on the primary domain with **host-only cookies** (`Secure`, `HttpOnly`, `SameSite`). Turnstile verifies exact parsed hostname labels per surface (primary domain for organizer/signup; verified campaign subdomain for public RSVP/join) + action binding.
   - **Canonical Handle Uniqueness:** Database enforces `UNIQUE` on hyphen-stripped normalized handle (preventing `maple-valley` vs `maplevalley` lookalikes), rejects `xn--` punycode and reserved route/infra slugs (`www`, `app`, `api`, `admin`, `mail`, `static`, `login`, `me`, `auth`, `docs`, `contact`, `privacy`, `terms`, `h`, `m`, `taro`, `unsubscribe`), and **never recycles deleted slugs**.
   - **Split Sign-In Pages (zero dual-form clutter):**
     - `/login` — Organizers only (single form + calm link: *"Volunteering for a campaign? View your shifts → `/me`"*). Validate `next` as a strict normalized relative path on the primary origin (reject protocol-relative / encoded bypasses).
     - `/me` — Volunteers only, no slug required (single passwordless email link form; Turnstile + rate limit; identical unauthenticated response regardless of account/campaign count; after verified auth, redirects straight to `/app/[orgSlug]/me` if linked to 1 campaign, or shows picker + header switcher if linked to 2+ campaigns via `person_accounts`, strictly isolated per org).
     - `/auth/confirm` — Keeps confirmation interstitial; removes `"Protected against automated email link scanners"` jargon and uses clean minimal branding (no unrequested `"Powered by Taro"` clutter).
   - **Stealth `/admin` & Hard-Enforced Read-Only "View As" Mode:**
     - Shared server-side Platform Admin guard returns the **exact same plain `404`** from BOTH `/admin` pages AND all `/admin` APIs for unauthenticated or non-Platform-Admin callers (real security stays `aal2` + server auth). Zero `/admin` links anywhere in the organizer app.
     - Single server-side guard validates `operator_view_sessions` against **DB `clock_timestamp()`** (`ended_at IS NULL AND expires_at > clock_timestamp()`), operator role, and `aal2` on **every** request. Never mints the target's auth session. Allows **only explicitly allowlisted read handlers**; rejects **all** mutations, broadcasts, CSV/workspace exports, lazy token/referral creation, and host-token minting (`403` — failing closed on expiry). Append-only audit logging for start, end, expiry, sensitive reads, and blocked mutation attempts.

3. **Pillar 3 — Organizer App Shell, Safe Media Uploads & Smoke-Test Blocker Fixes:**
   - **220px Left Sidebar** (collapsible mobile drawer) replacing the wrapping 10-tab top bar (fixes **O3** including `"Salesflare Logo"` alt-text bug):
     - Main: `Overview`, `People`, `Events`, `Calling`, `Broadcasts`
     - Under `Settings`: `General` (with **logo upload**), `Win Plan`, `Emails` (test-sends aligned to **signed-in admin's email**), `Team`
     - Pinned bottom: `Docs`, `Report a problem`, `Sign out`
     - **Field Log & Shift Debriefs** tucked under `Events` / `Settings → Win Plan` with helper copy tying them to Batch B Voter Outreach.
   - **Safe Media Uploads (Supabase Storage `taro-public-media`, server-mediated only):**
     - JPEG/PNG/WebP only (no SVG). **Decode with pixel-dimension limit, re-encode server-side, and strip EXIF/GPS metadata** (rejecting polyglots & decompression bombs).
     - Server-generated create-only object paths (`{org_id}/{uuid}.{ext}`, no upsert, fixed server MIME, `X-Content-Type-Options: nosniff`). Track exact object key on owning DB row; delete old object after commit on replace/delete + sweep orphans (including org deletion). Per-org upload quota + rate limit.
   - **Public Event Page (`/[orgSlug]/events/[eventId]`):**
     - 16:9 hero image (fallback banner if empty), big Time & Location blocks + **Open in Maps** static link (**no Leaflet external tile requests** — preserves strict CSP and zero attendee IP leakage to tile servers), 4-button Share Strip (`Share`, `Copy link`, `Email`, `Share QR code` via offline `<QrCodeSvg>`), accessibility checklist + free-text note, filterable event tags, sticky RSVP/Waitlist card, optional `https`-only Donate link.
     - **Optional public coordinates (geocoding deferred / strictly public-only):** Never geocode when `address_public = false`; null `geo_lat`/`geo_lng` immediately in the same transaction whenever address changes, virtual status toggles, or `address_public` flips `false`; round any public coords to 3 decimals; purge caches on change.
   - **Smoke-Test Fixes (C1–C9, O1–O4, PPL1–PPL5, E1–E4, B1–B4):**
     - **C1 (Blocker):** Prevent accidental implicit Enter-key submission on **select/dropdown controls only** (preserving keyboard/assistive-technology submit from text inputs & buttons, plus regression tests).
     - **C2–C9:** One-screen Calling setup (19 → ~6 steps) with `client_request_id` idempotency, queue-on-create (`max_queue_size` cap, all-or-nothing, returns count + skip-reason breakdown, allows 0-callable creation with clear amber breakdown), default script preselected + auto-title with date, two-column live caller with script visible & sticky disposition bar, End/Pause session + recap card, rename Release → `"Skip / put back in queue"`, clear stale banners, retry indicator (`will retry — attempt 1 of 3`), plain labels, empty-queue Add people CTA.
     - **E1–E4:** Share RSVP link + Copy + QR on published event detail; allow demo RSVPs inside demo workspace cleanly; Street Address optional for virtual events; surface recurring/host/waitlist controls & RSVP/capacity counts on event cards.
     - **PPL1–PPL5:** Directory table above fold (1 consolidated Export menu), accurate filtered search count + Clear/Add empty state, disable Bulk Apply until tag chosen, mark required fields with human errors + announce auto-tag `"Vols"`, neutral `"No phone on file"` instead of red `"PHONE BLOCKED"`.
     - **B1–B4:** Plain copy on Broadcasts (remove `"RFC 8058"`, `"Estimated drain time"`), disable Queue Broadcast at `0` recipients, helper link under Saved Segment dropdown pointing to `/people`; downloadable CSV template + column guide + plain labels on Import (`Preview Import` / `Import Supporters`); plain-English name-search merge picker on Duplicates; visible Copy Join Link action outside Settings.
     - **Planned Activity Due Date (M4):** Store optional due date **per activity** (`supporter_activities.due_at`) and derive the earliest open follow-up rather than destructively overwriting `people.next_follow_up_at`; show `"X follow-ups due"` badge on Overview & sidebar `People`.

4. **Pillar 4 — Live Calling Upgrades (`live-call-client.tsx`):**
   - **Default Starter Scripts** (Call Time + Volunteer Recruitment) pre-filled & editable.
   - **Script Merge Variables & Placeholder Guard** (`{{first_name}}`, `{{last_name}}`, `{{org_name}}`, `{{caller_name}}`, `{{event_title}}`, `{{next_shift_date}}`, `{{donate_url}}` — validated `https`-only) with safe fallbacks, clickable **insert-variable chips**, and an unresolved `{{variable}}` / `[Placeholder]` warning (ported from `CampaignOS` `copilot_core.js`) before sending broadcasts or saving scripts.
   - **Dialer Toggle (`Phone (tel:)` vs `Google Voice`) + Copy Number + Mid-Call Draft Persistence:** Persists in-progress notes/disposition drafts in `sessionStorage` so a mobile reload mid-call never wipes typed notes.
   - **Authenticated Mobile Companion QR (Zero Bearer Token in QR):** Scannable offline `<QrCodeSvg>` encodes the normal `/app/[orgSlug]/calling/[sessionId]?mobile=1` URL (requiring standard authenticated session — **no unauthenticated bearer token in QR**).
   - **2-Step Text Follow-Up Preview (`CallPage.html` pattern):** Shows the exact rendered message preview with **1. Open Messages to Send Text** (`sms:`) → **2. Mark Text Sent & Next Supporter** (plus `Copy text` / `Google Voice` copy mode and scannable `sms:` QR code), visible during call and after *Left Voicemail* / *No Answer* / *Answered — Positive*.
   - **Complete Supporter History** (scrollable timeline + profile link, `aal2`-gated pledges on Call Time) + **always-visible Quick Actions** (Book a Shift picker, Pledge preset chips `$25/$50/$100/$250/Custom`, Set follow-up date).

5. **Pillar 5 — Pizzazz, Mascot Helper, Typography & Design Consistency (P1–P8):**
   - **Button zones:** `rounded-full` pills on public/auth pages; crisp `rounded-lg` inside organizer workspace.
   - **Landing page polish:** `"Get started free"` / `"Docs"` nav, open-beta copy, +12px bottom padding inside hero shift card above `"6 spots left"` sticker, highlight C3b features.
   - **Typography:** Baloo/Nunito warmth on organizer headers/celebrations + plain, jargon-free microcopy everywhere.
   - **Floating Taro Mascot Support Bubble** in `/app/[orgSlug]` (popover: **Docs**, **Report a problem**, contextual page tip, playful boba confetti burst on click).
   - **Celebrations & Warm Empty States (`prefers-reduced-motion` compliant):** Cup-illustration empty states (Overview `"Needs attention"` all-clear, Broadcasts, People search, Duplicates, Empty queue), 3-step first-run checklist with **progress pearls**, `"Queue's brewing — N neighbors ready"` + pearl progress dots, animated check/count-up/fireworks/confetti on shift-full, RSVP confirmation, **session-end recap card**, and milestones (*first RSVP*, *50 calls*, *100th supporter*). Consistent loading skeletons + double-submit protection.

### Explicit Non-Goals (Held)
- **Batch B (Post-Beta):** Voter-universe phonebanking, Scale to Win (STW) bridge, VAN round-trip, full **Field Log** & **Shift Debriefs** integration.
- **Post-Beta Polish:** Vote Tripling, volunteer gamification/streaks/leaderboards.
- **Post-Pricing (After Beta):** Stripe billing ($50/mo Supported), **custom campaign domains**, SMS/Twilio, paid API integrations.
- **Open Item (Circle Back):** Supporter Profile → Referral Link `Rotate Link` / `Revoke Link` buttons.

---

## 2. Database Schema & Migration

File: `supabase/migrations/20270104000001_batch_c3c_beta_essentials.sql`

All new tables live in `public`, enable + force RLS, revoke `PUBLIC, anon, authenticated` writes, grant `ALL` to `service_role`, and use composite `(id, org_id)` foreign keys. All new `SECURITY DEFINER` RPCs set `SET search_path = pg_catalog, public, pg_temp`, explicitly `REVOKE ALL FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE` strictly to `service_role`.

### 2.1 Additions to Existing Tables
```sql
-- 1. Orgs lifecycle, metadata, handle normalization & quota controls
ALTER TABLE public.orgs
  ADD COLUMN org_type text CHECK (org_type IS NULL OR org_type IN (
    'local_race', 'county_state_race', 'issue_advocacy', 'neighborhood_civic', 'coalition_union', 'other'
  )),
  ADD COLUMN team_size text CHECK (team_size IS NULL OR team_size IN (
    'solo', '2_5', '6_15', '16_50', '50_plus'
  )),
  ADD COLUMN slug_canonical text GENERATED ALWAYS AS (replace(lower(slug), '-', '')) STORED,
  ADD COLUMN has_sample_data boolean NOT NULL DEFAULT false,
  ADD COLUMN broadcast_approved_at timestamptz,
  ADD COLUMN paused_at timestamptz,
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN purge_after timestamptz,
  ADD COLUMN logo_storage_key text,
  ADD COLUMN daily_broadcast_cap integer NOT NULL DEFAULT 10 CHECK (daily_broadcast_cap BETWEEN 0 AND 10000),
  ADD COLUMN monthly_broadcast_cap integer NOT NULL DEFAULT 250 CHECK (monthly_broadcast_cap BETWEEN 0 AND 100000),
  ADD CONSTRAINT orgs_lifecycle_mutex_check CHECK (NOT (paused_at IS NOT NULL AND deleted_at IS NOT NULL));

CREATE UNIQUE INDEX orgs_slug_canonical_uidx ON public.orgs (slug_canonical);

-- 2. Events media, accessibility, tags, sample flag & coordinates (null whenever private)
ALTER TABLE public.events
  ADD COLUMN hero_image_url text CHECK (hero_image_url IS NULL OR char_length(hero_image_url) <= 500),
  ADD COLUMN hero_storage_key text,
  ADD COLUMN accessibility_flags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN accessibility_note text CHECK (accessibility_note IS NULL OR char_length(accessibility_note) <= 500),
  ADD COLUMN event_tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN geo_lat double precision,
  ADD COLUMN geo_lng double precision,
  ADD COLUMN is_sample boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT events_private_no_coords_check CHECK (address_public = true OR (geo_lat IS NULL AND geo_lng IS NULL));

-- 3. Sample flag on people & per-activity due date on supporter_activities
ALTER TABLE public.people ADD COLUMN is_sample boolean NOT NULL DEFAULT false;
ALTER TABLE public.supporter_activities ADD COLUMN due_at timestamptz;
CREATE INDEX supporter_activities_org_due_idx
  ON public.supporter_activities (org_id, person_id, due_at ASC)
  WHERE status = 'planned' AND due_at IS NOT NULL;
```
- **Reserved slugs & handle constraint:** Validate `slug` as 3–63 lowercase ASCII DNS label (`^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$`, rejecting `xn--`), reject reserved infra/route names (`www`, `app`, `api`, `admin`, `mail`, `static`, `login`, `me`, `auth`, `docs`, `contact`, `privacy`, `terms`, `h`, `m`, `taro`, `unsubscribe`, `request-access`, `get-started`), and check existing org slugs before adding `orgs_slug_canonical_uidx`. Never recycle deleted slugs.

### 2.2 New Server-Only Tables
1. **`public.pending_org_signups`** — binds unauthenticated self-serve signup until email confirmation:
   `id uuid PK`, `client_request_id text NOT NULL`, `payload_hash text NOT NULL`, `email_hash text NOT NULL`, `org_name text`, `slug text`, `org_type text`, `team_size text`, `seed_sample_data boolean`, `expires_at timestamptz`, `provisioned_org_id uuid NULL`, `created_at timestamptz`.
   `UNIQUE (email_hash, client_request_id)`.
2. **`public.email_quota_global`** — singleton row (`id = 1`) enforcing global daily/monthly budget protecting Resend's free tier (`global_daily_cap = 95`, `transactional_reserve = 35`, `broadcast_daily_pool = 60`, `global_monthly_cap = 2800`).
3. **`public.email_quota_reservations`** — durable idempotent ledger keyed per outbox row:
   `id uuid PK`, `org_id uuid NULL FK orgs`, `outbox_id uuid UNIQUE`, `email_class text CHECK (IN ('transactional', 'broadcast', 'invite', 'support'))`, `quota_day_utc date NOT NULL`, `quota_month_utc date NOT NULL`, `status text CHECK (IN ('reserved', 'sent', 'released'))`, `created_at timestamptz`, `updated_at timestamptz`.
   - Lock order: `email_quota_global` (row `id = 1`) → `orgs` → `email_outbox` → `email_quota_reservations`.
   - Release **only** on never-attempted canceled sends; unknown provider outcomes remain charged.
4. **`public.operator_view_sessions`** — audit-logged 30-min read-only Operator `"View as"` sessions:
   `id uuid PK`, `operator_user_id uuid FK auth.users`, `target_org_id uuid FK orgs`, `target_user_id uuid NULL`, `reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 3 AND 240)`, `started_at timestamptz`, `expires_at timestamptz`, `ended_at timestamptz NULL`.
   - Partial unique index: `UNIQUE (operator_user_id) WHERE ended_at IS NULL` (one active view session per operator).
5. **`public.support_messages`** — stores `/contact` & in-app `"Report a problem"` submissions (plain text, retention policy 180 days):
   `id uuid PK`, `org_id uuid NULL`, `user_id uuid NULL`, `sender_email text`, `subject text CHECK (<= 160)`, `body text CHECK (<= 4000)`, `page_path text NULL`, `created_at timestamptz`.
6. **`public.storage_cleanup_queue`** — retryable post-commit Storage object deletion queue:
   `id uuid PK`, `bucket text NOT NULL`, `storage_key text NOT NULL UNIQUE`, `attempts smallint NOT NULL DEFAULT 0`, `created_at timestamptz`.

### 2.3 Key `SECURITY DEFINER` RPCs (Explicit Contracts)
- `public.provision_self_serve_workspace(p_user_id uuid, p_pending_signup_id uuid, p_client_request_id text, p_payload_hash text)` — **requires verified email-confirmed `auth.users` identity** (`p_user_id`), validates `pending_org_signups` ownership, enforces payload-hash idempotency (`409` on mismatch), validates canonical handle + reserved list, creates org (`broadcast_approved_at = NULL`, probationary `daily_broadcast_cap = 10`) + `admin` membership + optional sample data (`is_sample = true`), and writes PII-free `audit_log`.
- `public.clear_workspace_sample_data(p_org_id uuid, p_actor_user_id uuid)` — locks `orgs` then sample rows (`id ASC`). Triggers permanently set `is_sample = false` on any organizer edit or real reference (RSVP, activity, call, host). Deletes **only untouched `is_sample = true` rows** (never cascading real records or `audit_log`) and returns `{ deleted_events, deleted_people, kept_events, kept_people }`.
- `public.reserve_email_quota_for_outbox(...)` / `public.finalize_email_quota_reservation(...)` — single-transaction global + org ledger check using UTC windows; protects transactional reserve from broadcast exhaustion; releases strictly never-attempted rows.
- `public.transition_workspace_lifecycle(p_org_id uuid, p_actor_user_id uuid, p_target_state text, p_typed_slug text)` — enforces `active | paused | suspended | deleted` (requires `admin aal2` + fresh typed slug for `deleted`, sets `purge_after = now() + interval '30 days'`). Atomically cancels queued broadcasts/outbox rows, revokes host tokens, releases calling leases, and queues Storage cleanup on hard purge. Keeps unsubscribe & RSVP-cancel links working.
- `public.end_calling_session(p_org_id uuid, p_actor_user_id uuid, p_session_id uuid, p_status text)` — checks actor ownership/admin; locks `calling_sessions` → `people (id ASC)` → `call_queue_items (id ASC)`. Transitions only active unfinished leases of this session back to `'pending'` (completed/skipped remain terminal); `completed` is terminal and repeats are idempotent. Gates `pledges_cents` by `actor_can_access_org_financials` (`aal2`).
- `public.create_calling_session(...)` — explicitly `DROP FUNCTION`s prior signature (zero overloads); adds `p_client_request_id`, validates segment org & financial access + DNC inside the transaction, enforces `max_queue_size` (default `1,000`, all-or-nothing), and returns `{ session_id, enqueued_count, skip_reasons }` (0-callable allowed with clear breakdown).

---

## 3. Stage-Gated Implementation Plan (5 Stages)

- **Stage C3c-1 — Beta DB Migration, Quota Ledger, Sample Triggers, Lifecycle & RPCs:**
  - Migration `20270104000001_batch_c3c_beta_essentials.sql` (lifecycle mutex, canonical unique handles + reserved slugs, `events`/`people`/`supporter_activities` columns, `pending_org_signups`, `email_quota_global` + `email_quota_reservations`, `operator_view_sessions`, `support_messages`, `storage_cleanup_queue`, sample-adoption triggers, updated `public_events` view with `address_public` coord guard, and all hardened `SECURITY DEFINER` RPCs with explicit `DROP FUNCTION` / `REVOKE ALL` / `GRANT EXECUTE TO service_role`).
  - Regenerate DB types (`npm run db:types`), update Stage 7 security audit counts, write DB/RLS/concurrency test suite (concurrent global quota race, real RSVP racing sample clear, pause during drain, end-session racing disposition, overload check).
- **Stage C3c-2 — Beta APIs, Subdomain Proxy, Safe Uploads, Stealth `/admin` & Ops Hardening:**
  - Verified two-step self-serve signup (`POST /api/public/signup` → pending signup + email confirmation → `provision_self_serve_workspace`, global daily signup cap + kill switch + Turnstile + IP/email rate limits).
  - `/api/contact` + in-app report-a-problem endpoint (Turnstile, rate/length limits, quota-safe), full snapshot workspace export (manifest + no 10k truncation, secrets excluded), pause/resume/delete routes, clear-sample-data route, team invite E2E verification.
  - Server-mediated Storage image upload routes (org logo + event hero image: decode + pixel limit + re-encode + EXIF strip + UUID path + post-commit cleanup queue + per-org quota).
  - `src/proxy.ts` strict host-parsed subdomain rewrite (host-only cookies, allowlisted public routes, exact-label Turnstile hostname check, relative `next` open-redirect guard).
  - Uniform plain `404` on `/admin` pages **and** APIs for non-Platform-Admins + central read-only 30-min `"View as"` guard (DB `clock_timestamp()`, allowlisted reads only, fail-closed on expiry, append-only audit log).
  - Align `email-templates/test-send` to signed-in admin's email; wire `email_quota_reservations` into broadcasts, invites, outbox drain (rechecking lifecycle predicate right before send!); verify Sentry PII scrubbing.
- **Stage C3c-3 — App Shell Sidebar, Split Auth, Public/Event Redesign & Built-In `/docs`:**
  - 220px left sidebar (collapsible mobile drawer; `Settings`: `General` + logo upload, `Win Plan`, `Emails`, `Team`; Field Log & Shift Debriefs tucked; zero `/admin` link; fix `"Salesflare Logo"` alt text).
  - Split `/login` (organizers only) & slug-free `/me` (volunteers only, multi-campaign picker/switcher, identical pre-auth responses) + clean `/auth/confirm` copy.
  - Landing page (`/`), 2-column self-serve signup, final `/privacy` & `/terms`, `/contact`, and built-in Markdown `/docs` (`content/docs/*.md`).
  - Mobilize-style `/[orgSlug]/events/[eventId]` (hero image, big Time/Location, static Open in Maps link — zero Leaflet CSP/IP leaks, 4-button Share/QR strip, accessibility checklist + note, filterable event tags, sticky RSVP/Waitlist card, `https`-only Donate link).
  - `rounded-full` public/auth buttons vs `rounded-lg` organizer buttons.
- **Stage C3c-4 — Smoke-Test Fixes, Live Calling Upgrade, Mascot & Pizzazz Pass:**
  - **Calling (C1–C9 + Live Calling):** scoped Enter-key guard on selects/dropdowns only (keyboard-accessible, with regression test), one-screen setup (auto-enqueue + counts + default script + auto-title), starter Call Time & Volunteer scripts + `{{variable}}` substitution, chips & unresolved-placeholder warning, Dialer toggle (`tel:` vs `Google Voice`) + Copy number + `sessionStorage` mid-call draft persistence + authenticated Mobile Companion QR (no bearer token in QR), 2-step Text Follow-Up preview (`Open Messages` → `Mark Text Sent & Next`, plus `Copy`/`Google Voice`/QR), complete scrollable history, always-visible Pledge chips / Book a Shift / Follow-up date, sticky disposition bar, End/Pause session + recap card.
  - **CRM / Events / Broadcasts / Import (O1–O4, PPL1–PPL5, E1–E4, B1–B4, M4):** directory above fold + 1 Export menu, accurate search count, Bulk Apply disabled until tag chosen, neutral `"No phone on file"`, event Share/QR link, demo RSVP saveable, virtual events skip Street Address, Broadcast 0-recipient guard + unresolved `{{variable}}`/`[Placeholder]` warning + de-jargon + `/people` segment hint, Import CSV template + plain copy, plain-English name-search Duplicates merge, per-activity planned `due_at` → Follow-Up Queue + sidebar badge.
  - **Pizzazz (P1–P8):** floating **Taro mascot support bubble**, cup-illustration empty states, 3-step first-run checklist with progress pearls, `"Queue's brewing"` + pearl dots, animated check/count-up/confetti/fireworks (`prefers-reduced-motion`), consistent loading skeletons, Baloo/Nunito warmth.
- **Stage C3c-5 — Visual Browser Check, E2E Acceptance Suite, Backup Restore Drill & Launch Gate:**
  - Automated screenshot pass at desktop (`1440px`) + mobile (`390px`) checking nav wrapping, live caller thumb reach, and visual consistency.
  - `tests/integration/batch-c3c/stage-c3c-5-acceptance.test.ts` (2-step signup → sample edit/clear safety → team invite → global + org quota race → subdomain host-spoof/rewrite → uniform 404 `/admin` & every mutation blocked under `"View as"` → Calling C1/C2/end-session race → export/pause/delete).
  - Scheduled encrypted off-site Supabase DB + Storage backup **restore drill** documented in `docs/backup-restore-drill.md` (including opt-out/deletion replay check).
  - Full sequential verification gate (`db reset`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test`) and `ROADMAP.md` / `CHANGELOG.md` closeout → **Ready for Free Public Beta**.
