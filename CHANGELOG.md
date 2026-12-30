# Taro Changelog

All notable milestones shipped on `main` in chronological order (newest first).

---

## Batch C3c — Free-Beta Essentials, Built-In Docs, Subdomains, Smoke-Test Fixes & Pizzazz (2026-12-30)
**Spec:** [`docs/batch-c3c-beta-essentials-spec.md`](docs/batch-c3c-beta-essentials-spec.md) (v1.0 Frozen)  
**Verification:** `88/88` test files, `343/343` tests passed (`38/38` unit test files, `189/189` unit tests) · `17` migrations · `47` public tables · `98` `SECURITY DEFINER` RPCs · zero type drift, zero lint errors/warnings, clean production build.

- **Stage C3c-1 — Beta DB Migration, Quota Ledger, Sample Triggers, Lifecycle & RPCs:** Added migration `20270104000001_batch_c3c_beta_essentials.sql` (strict `orgs_lifecycle_mutex_check`, canonical hyphen-stripped unique handles & reserved slugs, `events`/`people`/`supporter_activities.due_at` columns, server-only `pending_org_signups`, `email_quota_global` + `email_quota_reservations`, `operator_view_sessions`, `support_messages`, `storage_cleanup_queue`, sample-adoption triggers, updated `public_events` rounded public coords & `public_shifts` excluding `is_sample` / non-operational orgs, `cancel_rsvp` operational guard, and hardened RPCs with zero duplicate overloads on `create_call_session`), regenerated DB types, updated Stage 7 security audit (`47` tables, `98` RPCs), and added `stage-c3c-1-db-and-rpcs.test.ts`.
- **Stage C3c-2 — Beta APIs, Subdomain Proxy, Safe Uploads, Stealth `/admin` & Ops Hardening:** Added strict trusted-host subdomain routing with tenant-isolated `/api/public/<slug>/...` passthrough in `src/proxy.ts` and Sentry PII scrubber; uniform plain `404` stealth `/admin` pages & APIs (with `aal1` step-up) and DB `clock_timestamp()`-validated 30-min read-only `"View as"` sessions; verified two-step signup (`POST /api/public/signup`, `/api/auth/provision-signup` email-hash binding, `/auth/confirm` auto-provisioning); `/api/contact`, `report-problem`, full chunked workspace export (fail-closed, secrets excluded), lifecycle & sample-clear APIs, invite quota enforcement, server-mediated WebP/EXIF-stripped `taro-public-media` uploads with orphan cleanup queue, aligned `email-templates/test-send`, and quota wiring across outbox/broadcast drains; added `stage-c3c-2-apis-proxy-admin.test.ts`.
- **Stage C3c-3 — App Shell Sidebar, Split Auth, Public/Event Redesign & Built-In `/docs`:** Replaced top bar with 220px left sidebar + mobile drawer (`Report a problem`, Docs, Sign out, zero `/admin` links, multi-campaign volunteer switcher) and Settings logo upload + Workspace Operations card; split `/login` (organizers) and slug-free `/me` (volunteers, anti-enumeration, operational-org picker) + clean `/auth/confirm`; updated landing page (open beta, Docs + Get started free, hero spacing), 2-column `/get-started` (`/request-access` redirect), `/contact`, finalized `/privacy` & `/terms`, and 6 built-in Markdown `/docs` guides (`content/docs/*.md`); redesigned `/[orgSlug]/events/[eventId]` (16:9 hero, Time/Location, static Open in Maps, 4-button Share/QR strip, accessibility checklist/note, filterable `?tag=` links wired to `/[orgSlug]`, https-only Donate link); added `batch-c3c-docs-and-event-validation.test.ts`.
- **Stage C3c-4 — Smoke-Test Fixes, Live Calling Upgrade, Mascot & Pizzazz:** Added `src/lib/calling/script-utils.ts` (starter scripts, merge variables, placeholder detector, C1 Enter-key `<select>` guard with IME awareness, sanitized SMS links, `sessionStorage` draft persistence) and `POST /api/orgs/[orgSlug]/calling/sessions/[sessionId]/end` (`requireOrgRole`); upgraded Calling Hub (one-screen setup + `client_request_id` + queue-on-create + skip-reason breakdown) and Live Calling (two-column script, Dialer toggle, authenticated companion QR, 2-step SMS follow-up, Quick Actions + pledge chips, scrollable history, End/Pause recap); polished Overview (`Follow-Ups Due`, 3-step checklist, Copy Join Link, milestones), People (single Export menu, Bulk Apply guard, neutral `"No phone on file"`, per-activity planned `due_at`), Events (Share RSVP link + QR, `<select>` guard), Broadcasts (de-jargon, 0-recipient guard, placeholder warning, `/people` hint), Import (CSV template + plain labels), Duplicates (name/email search picker), and `src/components/taro-pizzazz.tsx` (floating mascot helper, cup empty states, progress pearls, `prefers-reduced-motion` bursts); added `batch-c3c-calling-and-pizzazz.test.ts`.
- **Stage C3c-5 — Acceptance Suite, Backup Runbook & Full Sequential Gate:** Added `tests/integration/batch-c3c/stage-c3c-5-acceptance.test.ts` (4 E2E journeys), wrote `docs/backup-restore-drill.md`, updated 11 pre-C3c test fixtures to populate `suspended_at` for `orgs_lifecycle_mutex_check`, handled `40P01` deadlock retry in `stage-c3c-1` concurrency races, passed the full sequential verification gate (`db reset --no-seed`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test` — `88/88` files, `343/343` tests), and closed out `ROADMAP.md` and `CHANGELOG.md` (**Ready for Free Public Beta**).

---

## Batch C3b — Recurring Events, Shift Waitlists, Host Flow, CRM Beef-Up, `/join`, Share Kit & CSV Bridges (2026-12-29)
**Spec:** [`docs/batch-c3b-events-crm-acquisition-spec.md`](docs/batch-c3b-events-crm-acquisition-spec.md) (v1.0 Frozen)  
**Verification:** `83/83` test files, `321/321` tests passed (`36/36` unit test files, `181/181` unit tests) · `16` migrations · `41` public tables · `92` `SECURITY DEFINER` RPCs · zero type drift, zero lint errors/warnings, clean production build.

- **Stage C3b-1 — Database Migration, RPCs, Views & DB/RLS Tests:** Added migration `20270103000001_batch_c3b_events_crm_acquisition.sql` (`event_series`, `shift_waitlist_entries`, `event_hosts`, `people.next_follow_up_at` / `next_follow_up_note`, nullable `email_outbox.event_id` & `notification_log.event_id` for `join_welcome`, updated `public_events` with `series_id` / `occurrence_index` and `public_shifts` with `waitlist_enabled` / boolean `has_waitlist`, single-pass engagement ladder CTE, all 20 FKs reconciled in `merge_supporter_people`, and 15 new `SECURITY DEFINER` RPCs with zero duplicate overloads), regenerated DB types, updated Stage 7 security audit (`41` tables, `92` RPCs), and added `stage-c3b-1-db-and-rpcs.test.ts`.
- **Stage C3b-2 — Recurring Events, Shift Waitlists & Host Check-In APIs:** Added `event-series` (`POST`, `PATCH`, `cancel`), event host manager (`GET`/`POST`/`DELETE`), and `/api/host/[token]` (`GET`, `check-in`, `walk-in` with key-version validation, dual rate limits, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`); wired `join_waitlist: true`, `preallocateManageTokens`, and `waitlist_joined` / `waitlist_promoted` (ICS `REQUEST`) emails across RSVP/manage/portal/shift/series/merge flows; updated Stage 7 deferred-route regex to `/voter-file/i` and added Stage C3b-2 unit & integration tests.
- **Stage C3b-3 — CRM Beef-Up, Evergreen `/join`, Personal Share Kit & CSV Export / Action Network Bridge APIs:** Added `people/follow-ups` (Platform Admin note redaction), `people/[personId]/touch`, `people/bulk`, `segments/seed-starters`, `POST /api/public/[orgSlug]/join` (Turnstile hostname/action check, honeypot, dual rate limits, zero-mutation anti-enumeration, `join_welcome` outbox drain), `me/referral-code` + aggregate `share_kit` on `/me`, formula-hardened `exports/people.csv` (`standard` & `action_network` excluding DNC and mapping `unsubscribed` / `bounced`) and `events/[eventId]/roster.csv` (Platform Admin flat-denied `403`), and Action Network import aliases with one-way `bad_email` persistence; added Stage C3b-3 unit & integration tests.
- **Stage C3b-4 — All Batch C3b UI Surfaces:** Built zero-dependency offline SVG QR encoder (`src/lib/qr.ts`, `<QrCodeSvg />`) and client-safe `src/lib/events/series-grouping.ts`; set HTTP `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on `/h/:path*` in `next.config.ts`; enhanced `/[orgSlug]` (filters, series grouping, `has_waitlist` badge, `/join` CTA) and public RSVP waitlist mode; created `/[orgSlug]/join` and `/h/[token]` (mobile check-in, walk-in drawer, printable sheet, public-event QR code); added recurring series panel, shift waitlist toggle/count, Roster CSV link, and `<EventHostManager />` in organizer event screens; upgraded People directory (Follow-Up Queue, Engagement Stage badges/filter, Bulk Actions bar, Starter Segments button, Standard + Action Network CSV export links), supporter detail (`Recruited (N)`, Log Touch + Follow-Up, text/mail helpers), and `/app/[orgSlug]/me` Personal Share Kit card; added `batch-c3b-ui-and-qr.test.ts`.
- **Stage C3b-5 — End-to-End Acceptance Suite, Full Sequential Gate & Closeout:** Added `tests/integration/batch-c3b/stage-c3b-5-acceptance.test.ts` (4 E2E journeys covering recurring series + FIFO waitlist auto-promotion via `DELETE /api/manage/[token]` + series cancel closure, host `/h/[token]` check-in/walk-in/zero-overwrite/revocation, starter segments + follow-up redaction + bulk actions + engagement ladder, and evergreen `/join` + Share Kit + Action Network CSV round-trip), updated pre-C3b assertions in `stage-c1-5-acceptance.test.ts` (`public_events`/`public_shifts` columns) and `stage-c1-5-5-acceptance.test.ts` (`/me` `share_kit`), passed the full sequential verification gate (`db reset --no-seed`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test` — `83/83` files, `321/321` tests), and updated `ROADMAP.md` and `CHANGELOG.md`.

---

## Batch C3a — CSV People Import, Admin Dedupe/Merge, Broadcast Email & `/me` Self-Service (2026-12-29)
**Spec:** [`docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md`](docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md) (v1.1)  
**Verification:** `76/76` test files, `293/293` tests passed (`33/33` unit test files, `168/168` unit tests) · `15` migrations · `38` public tables · `77` `SECURITY DEFINER` RPCs · zero type drift, zero lint errors/warnings, clean production build.

- **Stage C3a-1 (`9b97d83`) — Schema, RLS & RPCs:** Added migration `20270101000001_batch_c3a_import_dedupe_broadcast_self_service.sql` (`people.broadcast_opt_out`, `org_private_settings` disclosure fields, `person_unsubscribe_aliases`, `person_referral_aliases`, `people_imports`, `broadcast_emails`, `broadcast_sends`, and all Batch C3a `service_role`-only `SECURITY DEFINER` RPCs), regenerated DB types, updated Stage 7 security audit (`38` tables, `77` RPCs), and added Stage C3a-1 DB/RLS/RPC tests.
- **Stage C3a-2 — CSV People Import & Admin Dedupe/Merge APIs:** Added `src/lib/people/csv-import.ts` (RFC 4180 parser, BOM strip, strict UTF-8 & binary rejection, 2 MiB raw-byte & 2,000-row caps, phone/array/opt-out normalization, `40P01`/`40001` retry up to 2x), 5 API routes (`people/import/preview`, `people/import`, `people/imports`, `people/duplicates`, `people/merge`), unit & integration tests, and updated Stage 7 deferred-route regex.
- **Stage C3a-3 — Broadcast Email APIs, Cron Phase 4, Unsubscribe Scope & Resend Webhook:** Added `src/lib/email/broadcast.ts` (HTML-escaped safe Markdown renderer, Taro Brand Kit layout with disclosures, canonical Postgres `jsonb::text` SHA-256, live eligible estimator, Cron Phase 4 drain with `15s` budget / `150ms` throttle / guarded terminal updates / `429` attempt-preserving retry), 6 broadcast routes (`broadcasts`, `[broadcastId]`, `estimate`, `test-send`, `send`, `cancel`), `/unsubscribe/[token]?scope=broadcast` timestamp preservation + alias fallback, and idempotent Resend webhook bounce/complaint attribution.
- **Stage C3a-4 — `/me` Supporter Self-Service APIs & All Batch C3a UI Surfaces:** Expanded `GET`/`PATCH /api/orgs/[orgSlug]/me`, added `/me/rsvps/[rsvpId]/cancel` and `/reschedule` (with `scheduleOutboxDrain`), wired `paid_for_by` / `mailing_address` in workspace settings, added Broadcasts & People sub-nav links, and built all 4 UI surfaces (Import Wizard, Duplicates & Merge Console with manual ID merge fallback, Broadcast Hub & Composer, and `/app/[orgSlug]/me` Self-Service Portal).
- **Stage C3a-5 — End-to-End Acceptance Suite & Closeout:** Added `tests/integration/batch-c3a/stage-c3a-5-acceptance.test.ts` (4 end-to-end journeys covering 2,000-row import + savepoint isolation + idempotency, duplicate detection → merge → post-merge unsubscribe & referral aliases, broadcast lifecycle + cancel-during-failure race + idempotent webhook attribution, and `/me` self-service profile edit/reschedule/cancel), passed the full sequential verification gate (`db reset --no-seed`, `db:types:check`, `db:reset:demo`, `typecheck`, `lint`, `build`, `npm test`), and updated `ROADMAP.md` and `CHANGELOG.md`.

---

## Security, Efficiency & Stack Audit (2026-12-23)
**Commits:** `4ed908b`, `af32250`..`d282fab`  
**Verification:** `15` migrations · `38` public tables · `77` `SECURITY DEFINER` RPCs · `31/31` unit test files (`140/140` unit tests) · `0` `npm audit` vulnerabilities · zero lint errors/warnings, zero type errors.

- **Security & Efficiency Pass 1 (`4ed908b`):** Hardened cron `GET` auth, global security headers, schema bounds, RSVP error allowlist, alias unsubscribe lookup, export pagination, and auth guard performance.
- **Efficiency Pass (`af32250`, `7cee98c`):** Cached RSC auth lookups (`E1`), lazy-loaded MFA factors, made outbox draining non-blocking (`E6`), moved Turnstile ahead of rate limiting (`M2`), added prod IP fallback & RSVP 500 guard (`M3`), and shipped migration #15 for single-pass segment counts (`E2`).
- **Stack Upgrade & Nonce CSP (`e5d6d5c`, `9a67f34`, `d282fab`):** Upgraded to `next@^16.5.3`, `eslint-config-next@^16.5.3`, `zod@^4.6.7`, and `vitest@^5.1.2`; migrated `middleware.ts` → `src/proxy.ts` and `vitest.config.mts`; enforced per-request nonce-based CSP (`M1`).

---

## Smoke-Test Fix Sweep — Copy, Brand, Safety & Screen Optimization (2026-12-23)
**Spec:** [`docs/taro-smoke-test-fix-spec.md`](docs/taro-smoke-test-fix-spec.md) (v1.0)  
**Commits:** `3cc9c79`, `bea8c64`..`060b360`

- **Stages 1–4 (`3cc9c79`, `bea8c64`, `2f9308d`, `27be4b4`):** Graceful Turnstile fallback, future-shift public filtering, daytime demo seed, strict email sender enforcement; human API error contract, shared enum label maps, dev-speak sweep, US `"canceled/canceling"` spelling; shared two-step inline destructive confirms, roster-first event detail, sole-admin removal guard; per-route loading skeletons, explicit query error states, and public page fetch dedupe.
- **Stages 5–7 (`71bd012`, `582c4e8`, `e5133c8`):** Outlined Taro brand SVGs, collapsed single token vocabulary, WCAG AA contrast fixes, org brand color contrast floor & live preview; `/request-access` pilot inquiry flow, demo RSVP notice, homepage conversion, supporter sign-in entry points, `/privacy` & `/terms` pilot notices; list-first screens, search/pagination, unified forms, and 44px accessibility targets.
- **Stages 8–10 (`3e30931`, `1a9b7c2`, `060b360`):** Read-only Platform Admin mode across `/app/[orgSlug]` with banner and consistent Operator Console naming; dirty-state unsaved-change warnings, email template sample preview & test-send, status semantics (`show_rate`, pipeline stage); per-route `<title>` polish, font weights, manifest, light-only meta, and unified CSV/ICS wording.

---

## Batch C3a — Stage C3a-1: Schema, RLS & RPCs (2026-12-22)
**Spec:** [`docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md`](docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md) (v1.1)  
**Commit:** `9b97d83`

- Added migration `20270101000001_batch_c3a_import_dedupe_broadcast_self_service.sql` (`people.broadcast_opt_out`, `org_private_settings` disclosure fields, `person_unsubscribe_aliases`, `person_referral_aliases`, `people_imports`, `broadcast_emails`, `broadcast_sends`, and all Batch C3a `service_role`-only `SECURITY DEFINER` RPCs), regenerated DB types, updated Stage 7 security audit (`38` tables, `77` RPCs), and added Stage C3a-1 DB/RLS/RPC tests.

---

## Batch C2 — Relationship Calling Engine & Shift Debrief (2026-12-22)
**Spec:** [`docs/batch-c2-relationship-calling-and-debrief-spec.md`](docs/batch-c2-relationship-calling-and-debrief-spec.md) (v1.1, Frozen — `b02afc5`)  
**Verification:** `58/58` test files, `185/185` tests passed · `13` migrations · `33` public tables · `63` `SECURITY DEFINER` RPCs · zero type drift, zero lint errors/warnings, clean production build.

- **Stage C2-1 (`5280869`) — Schema, Direct RLS, 13 New `service_role` RPCs & Upgraded Digest Stats:**
  - Added 6 tables (`call_scripts`, archive-only `call_script_versions`, `call_sessions`, `call_queue_items`, `call_results`, `shift_debriefs`) with denormalized `script_type`/`session_type` composite FKs, org-wide single-lease guard, `BEFORE UPDATE OF leased_by` user-deletion lease release trigger, `events` delete debrief-ref cleanup trigger, `idempotency_key` uniqueness, and 11-tag controlled `issue_tags[]` enum.
  - Added direct, non-join RLS policies and 13 `service_role`-only `SECURITY DEFINER` RPCs (including rejecting `requires_financial_access` segments on `volunteer_recruitment` even for `admin`, `heartbeat_call_queue_lease`, `outreach_touch` strictly on `answered_*` in `volunteer_recruitment`, atomic inline shift RSVP preserving caller lease on `shift_full`, and upgraded zero-PII `get_weekly_digest_stats`); updated Stage 7 audit (`33` tables, `63` RPCs) and added `batch-c2-schema-rls.test.ts`.
- **Stage C2-2 (`a85a173`) — Phone Sanitization, Calling Validation & Scripts/Sessions/Queue APIs:**
  - Added `src/lib/phone.ts` (`sanitizePhoneForTelHref` with raw-input control/injection guards, extension stripping, and `+1` US normalization), `src/lib/validation/calling.ts`, and 5 org API routes (`calling/scripts`, `calling/scripts/[scriptId]`, `calling/sessions`, `calling/sessions/[sessionId]`, `calling/sessions/[sessionId]/populate`) + unit & integration tests.
- **Stage C2-3 (`808850c`) — Live Calling APIs, Shift Debrief APIs & Upgraded Zero-PII Weekly Digest:**
  - Added live calling routes (`claim`, `heartbeat`, `release`, `result` with Node-side HMAC manage token generation and best-effort `email_outbox` drain on fresh inline RSVPs) and shift debrief CRUD routes (`debriefs`, `debriefs/[debriefId]`).
  - Upgraded `src/lib/email/weekly-digest.ts` with static `ISSUE_TAG_LABELS`, zero-PII `last_7d_debriefs`, and `volunteer_recruitment`-only `last_7d_volunteer_calls`.
- **Stage C2-4 (`7954648`) — Calling Hub, Live Call Page, Profile Call History & Shift Debriefs UI:**
  - Added staff-only **Calling** nav link, `/app/[orgSlug]/calling` hub, mobile-first `/app/[orgSlug]/calling/[sessionId]` live caller UI (5-minute heartbeat, `tel:` link, client `idempotency_key`, inline shift RSVP, pledge logging & `external_donate_url` copy, `lease_lost`/`dnc_suppressed` recovery banners), financial-gated **Call History** on `/app/[orgSlug]/people/[personId]`, and **Shift Debriefs** panel on `/app/[orgSlug]/field-log`.
- **Stage C2-5 — Final Acceptance & Full Regression Gate:**
  - Added `tests/integration/batch-c2/stage-c2-5-acceptance.test.ts` (5 end-to-end journeys covering Volunteer Recruitment + Win Plan exclusion, `shift_full` lease preservation + idempotency, Call Time financial isolation + mid-call revocation, cross-session single-lease + DNC cascade + `auth.users` deletion, and Shift Debrief RBAC + zero-PII Weekly Digest) and passed the full `58/58` (`185/185`) regression suite on the first run.

---

## Batch C1.5 — Supporter CRM Seams (2026-12-22)
**Spec:** [`docs/batch-c1-5-crm-seams-spec.md`](docs/batch-c1-5-crm-seams-spec.md) (v1.1, Frozen — `ddbabc4`)  
**Verification:** `53/53` test files, `159/159` tests passed · `12` migrations · `27` public tables · `50` `SECURITY DEFINER` RPCs · zero type drift, zero lint errors/warnings, clean production build.

- **Stage C1.5-1 (`2246bad`) — Schema, RLS, Canonical Segment Evaluator & 12 New `service_role` RPCs:**
  - Extended `public.people` (attribution, `referral_code`, typed profile fields & normalized arrays, staff-linked `owner_person_id` with membership-delete cleanup trigger, `next_action_at`, `pipeline_stage`, full contactability flags), `public.rsvps` (per-RSVP attribution), and `public.supporter_activities` (ordered `fulfilled_on` backfill + bidirectional `CHECK`).
  - Created `public.person_external_ids` (finance-isolated `actblue`/`ngp` RLS), `public.supporter_tags`, `public.person_tags`, and `public.saved_segments` (with standalone `saved_segments_org_name_idx` and financial consistency `CHECK`).
  - Added canonical `private.segment_matching_people`, updated `create_or_update_rsvp` (new-row-only first-touch, silent sanitize/self-referral null), `claim_due_reminders` & `claim_due_followups` (`do_not_contact`/`bad_email` suppression), explicit `DROP FUNCTION` for 6 modified C1 RPCs, and 12 new `service_role`-only RPCs; updated Stage 7 security audit (`27` tables, `50` RPCs) and added `batch-c1-5-schema-rls.test.ts`.
- **Stage C1.5-2 (`f6546e3`) — Validation, Public Attribution, Send-Time DNC Suppression & Seams APIs:**
  - Extended `src/lib/validation/supporters.ts` and `src/lib/validation/rsvp.ts` (strict 14-key `segmentFilterSpecSchema`, tolerant `sanitizePublicAttribution`, array normalization, `fulfilled_on` rules).
  - Wired sanitized attribution into `POST /api/public/[orgSlug]/events/[eventId]/rsvp`, added send-time `do_not_contact`/`bad_email` terminal suppression in `reminders.ts` & `followups.ts` (leaving transactional `outbox.ts` untouched), and built 8 new org API routes (`tags`, `people/[personId]/tags`, `external-ids`, `referral-link` with CSPRNG retry + `admin (aal2)` rotate/revoke, `assignment`, and `segments`).
- **Stage C1.5-3 (`eb5743c`) — Upgraded CRM Directory, Profile, Pledge Fulfillment & CSV Export APIs:**
  - Upgraded `/people` (`segment_id`, view-only `include_dnc`, `sort_by`, ad-hoc filters, pledged vs. fulfilled totals), `/people/[personId]` (tags, financial-gated external IDs, live `email_suppressions`, reliability metrics, `can_clear_dnc`), `/activities` (`fulfilled_on`), and `admin (aal2)` `/people/export.csv` (15 new formula-safe columns).
  - Disambiguated 3 `rsvps -> people` PostgREST embeds (`people!rsvps_person_id_org_id_fkey!inner(...)`) following the addition of `rsvps_referrer_org_fkey`.
- **Stage C1.5-4 (`2e2f035`) — CRM Seams UI & Public Attribution Forwarding:**
  - Preserved `?ref=`/`?src=`/`?utm_*` across `/[orgSlug]` → `/[orgSlug]/events/[eventId]` and forwarded silently on RSVP submit.
  - Upgraded `/app/[orgSlug]/people` (Saved Segments bar, Tag manager, Filter & Sort bar, Pledged vs. Fulfilled KPIs, inline Lapsed quick-assign), `/app/[orgSlug]` (`CaptainCandidatesCard` quick-assign), and `/app/[orgSlug]/people/[personId]` (Reliability strip, Contactability panel, Tags/Fields/Ownership/Attribution, financial-gated External IDs, Referral Link copy/rotate/revoke, and Pledge Fulfillment UI).
- **Stage C1.5-5 — Final Acceptance & Full Regression Gate:**
  - Added `tests/integration/batch-c1-5/stage-c1-5-5-acceptance.test.ts` (6 end-to-end journeys covering referral non-poisoning, self-referral/oversized UTM resilience, DNC suppression vs. transactional confirmation, financial isolation, `/me` non-leakage, and fail-closed missing tags + `tag_in_use` `409`), cleaned up the final lint warning, and passed the full `53/53` (`159/159`) regression suite.

---

## Batch C1 — Supporter CRM, Unified Profile & Progressive Supporter Access (2026-12-22)
**Spec:** [`docs/batch-c1-supporter-crm-spec.md`](docs/batch-c1-supporter-crm-spec.md) (v1.1, Frozen — `a2d65b8`)  
**Verification:** `48/48` test files, `135/135` tests passed · `11` migrations · `23` public tables · `38` `SECURITY DEFINER` RPCs · zero type drift, zero lint warnings, clean production build.

- **Stage C1-1 (`9469685`) — Schema, RLS & 9 `service_role` RPCs:**
  - Added `memberships.can_call_time` (with `memberships_call_time_role_check` leaving `memberships` strictly staff-only), `people.notes` & `updated_at`, and `rsvps_org_person_idx`.
  - Created server-only `public.person_accounts` (`ON DELETE CASCADE`, zero `anon`/`authenticated` grants or policies) and `public.supporter_activities` (staff-only RLS, `staff_only` default, `donation_pledge` `amount_cents` invariant, `created_by_person_id` seam).
  - Added `private.can_access_org_financials`, `private.actor_can_access_org_financials`, and 9 `service_role`-only RPCs (`create_supporter_person`, `update_supporter_person`, `create_supporter_activity`, `update_supporter_activity`, `delete_supporter_activity`, `update_member_capabilities`, `link_verified_person_accounts`, `get_org_supporter_summary`, `list_org_supporters`) enforcing NULL-safe SQL auth checks, stored+new `activity_type` immutability, and `donation_pledge` exclusion from field engagement/lapsed dates.
- **Stage C1-2 (`2d06128`) — Auth Guards, Validation & Post-OTP Linking:**
  - Extended `src/lib/auth/guards.ts` with `canCallTime`, `personAccounts`, `canAccessOrgFinancials`, `requireOrgFinancialAccess` (per-org `aal2` step-up), `requireSupporterOrMember`, and supporter routing in `postLoginDestination`.
  - Added `src/lib/validation/supporters.ts` and `POST /api/orgs/[orgSlug]/supporter-access` (Turnstile, atomic per-IP and pre-lookup per-email rate limits, generic `200` anti-enumeration, zero request-time linking).
  - Added scanner-safe `supabase/templates/confirmation.html` and wired `link_verified_person_accounts` strictly inside `POST /auth/confirm` after `verifyOtp` succeeds.
- **Stage C1-3 (`6e77723`) — Supporter CRM, Activity, Capability & `/me` APIs:**
  - Upgraded `GET`/`POST /api/orgs/[orgSlug]/people`, added `GET`/`PATCH /api/orgs/[orgSlug]/people/[personId]` (preserving `admin`-only `DELETE`), added `POST`/`PATCH`/`DELETE` supporter activity routes, added `PATCH /api/orgs/[orgSlug]/members/[membershipId]` (clearing `can_call_time` on promotion to `admin`), and added strictly allowlisted `GET /api/orgs/[orgSlug]/me` with full-history impact counts.
- **Stage C1-4 (`607ba53`) — Supporter CRM, Profile, Self-Portal & Team UI:**
  - Upgraded `/app/[orgSlug]/people` (open to `organizer`, `admin (aal2)`, read-only `platform_admin (aal2)`, clickable breakdown pills, highlighted `Lapsed (30d+)` filter, `+ Add Supporter` modal, `admin`-only Export CSV & Delete).
  - Added `/app/[orgSlug]/people/[personId]` (contact editor, **"Mark Contacted Today"**, staff notes, `+ Log Activity`, unified timeline with "Load older"), `/app/[orgSlug]/me` (branded Supporter "Your Impact" portal), and `Call Time / Donor Access` toggle on `/app/[orgSlug]/members`.
  - Audited and hardened all 10 staff pages under `/app/[orgSlug]/` to redirect supporter-only sessions to `/app/[orgSlug]/me`.
- **Stage C1-5 — Final Acceptance & Regression Pass:**
  - Added `tests/integration/batch-c1/stage-c1-5-acceptance.test.ts` verifying `public_*` view isolation, zero-friction public RSVPs, concurrent duplicate email `[201, 409]`, org-local timezone boundaries (`Pacific/Kiritimati` vs `Pacific/Niue`), and `/me` + PostgREST supporter isolation.

---

## Batch D — Email Templates, Post-Shift Follow-Ups & Weekly Digest (2026-12-22)
**Spec:** [`docs/batch-d-email-templates-and-followups-spec.md`](docs/batch-d-email-templates-and-followups-spec.md) (v1.2, Frozen — `b891710`)  
**Verification:** `43/43` test files, `109/109` tests passed.

- **Stage D1 (`b946f0c`):** Added `org_email_templates`, `followup_sends` (SMS-ready `channel` dedupe constraint), `weekly_digest_sends`, `org_private_settings` automation toggles (default OFF), atomic payload-freeze columns across all 4 queue tables, and 8 `service_role`-only RPCs using built-in `pg_catalog.sha256`.
- **Stage D2 (`80c0a90`):** Built pure token/template renderer (5 editable keys, strict allowlists, 100% HTML-escaped paragraphs, 18 V0.1 byte-identical regression snapshots), Zod validation, shared atomic first-writer-wins `freezeOrLoadQueuePayload` (`23h` cutoff → `unknown`), and `429` bounded `Retry-After` handling.
- **Stage D3 (`408d1b4`):** Implemented `processDueFollowups` (`1h–72h` window, `30m` grace buffer, `attended` precedence, `150ms` throttle, `15s` phase budget), `processDueWeeklyDigests` (Monday 8:00 AM org-local, exact Batch A Win Plan equivalence, zero volunteer PII, `election_date + 7` cutoff), scanner-safe `GET`/`POST /unsubscribe/digest/[token]` with signed `${orgId}.${keyVersion}.${mac}` tokens, and 5-phase isolated cron runner with `25h` PII payload scrubbing.
- **Stage D4 (`77ce89e`):** Built 6 org email template/settings API routes (`GET`/`PUT`/`DELETE`, server-side `POST /preview`) and Organization Settings → Emails UI (sandboxed `<iframe sandbox="" />` preview, clickable variable chips, suppression warning banner).
- **Stage D5:** Added `stage-d5-acceptance.test.ts` covering `public_*` views, pre-freeze vs post-send RSVP flip, and outbox template-lookup fallback.

---

## Batch A — Win Plan & Field Log (2026-12-22)
**Spec:** [`docs/batch-a-win-plan-field-log-spec.md`](docs/batch-a-win-plan-field-log-spec.md) (v1.4, Frozen — `9ea7988`)  
**Verification:** `36/36` test files, `92/92` tests passed (`6d254de`..`217bb04`).

- Added `win_plan_settings`, `field_log`, and `get_win_plan_aggregates` SQL RPC.
- Implemented pure Win Plan calculation engine (`src/lib/win-plan.ts`) with live calibration thresholds, turnout scenarios, rolling 14-day pace, and `paceHealth` classification.
- Built Overview pacing dashboard, Needs Attention cards, Win Plan settings UI, Field Log CRUD + Check-in → Field Log bridge, and paginated CSV export.

---

## V0.1 — Core Multi-Tenant Volunteer & Event Platform (2026-12-21)
**Spec:** [`docs/v0-build-spec.md`](docs/v0-build-spec.md)  
- Stages 1–7: 16 core tables, strict RLS & public views, passwordless OTP auth with `aal2` TOTP MFA for `admin`/`platform_admin`, public event & shift RSVP pages, organizer check-in, Resend email outbox & 24h/2h reminders, Resend bounce/complaint webhook suppressions, CSV exports, and Stage 7 security audit suite.
