# Taro Roadmap

> **Positioning:** Supporter relationship management for grassroots electoral and issue campaigns.
> **North Star:** A campaign has two true objectives—**(1) get votes**, and **(2) raise money to build capacity for getting votes**. Taro turns campaign spreadsheets into tracked field operations, a unified supporter capacity pool, and honest operational & causal insights—without bloating into campaign donation processing or FEC/state compliance filing.
> **Business Model:** Free for everyone · **$50/mo Supported** (human support via Stripe) · **Consulting** as the higher-level add-on. One core codebase—all campaign surfaces stay intact.

---

## Shipped on `main` (17 Migrations · 47 Public Tables · 98 `SECURITY DEFINER` RPCs · 88 Test Files / 343 Tests)

### V0.1 — Multi-Tenant Foundation (Complete)
- Multi-tenant Next.js + Supabase Postgres architecture with strict RLS, zero client-side DB writes (`service_role`-only `SECURITY DEFINER` RPCs), and immutable `audit_log`.
- `admin` (`aal2` TOTP MFA), `organizer`, and `platform_admin` (`aal2`) RBAC; public views (`public_orgs`, `public_events`, `public_shifts`) as the only `anon`-readable objects.
- Public RSVP pages, check-in workflows, scanner-safe magic links (`/auth/confirm`, `/m/[token]`, `/unsubscribe/[token]`), Resend email outbox, and 24h/2h volunteer shift reminders.

### Batch A — Win Plan & Field Log (Complete)
- `win_plan_settings`, `field_log`, and pure Win Plan calculation engine (`src/lib/win-plan.ts`).
- Overview pacing health, Turnout Scenarios, Needs Attention cards, Check-in → Field Log bridge, and paginated CSV export.
- Governing spec: [`docs/batch-a-win-plan-field-log-spec.md`](docs/batch-a-win-plan-field-log-spec.md)

### Batch D — Email Templates, Follow-Ups & Weekly Digest (Complete)
- 5 editable engagement templates (`confirm`, `reminder_24h`, `reminder_2h`, `post_shift_thanks`, `missed_shift_reengage`) with strict token allowlists, XSS-safe plain-text rendering, and sandboxed live preview.
- Atomic complete-payload freeze across all 4 email queue tables (`23h` idempotency cutoff, `25h` PII payload scrub, `429` bounded `Retry-After`).
- Automated post-shift follow-ups (default OFF, `1h–72h` window, `30m` check-in buffer, SMS-ready `channel` dedupe constraint) and Monday 8:00 AM org-local Weekly Coordinator Digest (zero volunteer PII, scanner-safe signed RFC 8058 unsubscribe).
- Governing spec: [`docs/batch-d-email-templates-and-followups-spec.md`](docs/batch-d-email-templates-and-followups-spec.md)

### Batch C1 — Supporter CRM, Unified Profile & Progressive Supporter Access (Complete)
- Unified 3-tier access model (`admin` + `aal2`, `organizer` + optional per-org `can_call_time` + `aal2`, and passwordless `supporter` via server-only `person_accounts` with zero PostgREST table exposure and zero login wall on public RSVPs).
- `supporter_activities` (`yard_sign`, `house_party`, `donation_pledge`, `endorsement`, `outreach_touch`, `custom`, with `created_by_person_id`) with strict in-RPC financial isolation and `donation_pledge` excluded from field engagement/lapsed calculations.
- Upgraded `/app/[orgSlug]/people` CRM directory with distinct-person breakdowns and live org-local `Lapsed (30d+)` filter, `/app/[orgSlug]/people/[personId]` unified timeline, and `/app/[orgSlug]/me` Supporter "Your Impact" portal.
- Governing spec: [`docs/batch-c1-supporter-crm-spec.md`](docs/batch-c1-supporter-crm-spec.md)

### Batch C1.5 — Supporter CRM Seams (Complete)
- **Source Attribution & Referral Links:** `source_code`, `utm_source`, `utm_medium`, `utm_campaign`, `referrer_person_id` captured on public RSVPs (new-row-only first-touch on `people`, per-RSVP on `rsvps`, self-referral & bad-input resilient) and manual supporter creation, with per-supporter CSPRNG referral links, org-landing-to-event query param forwarding, and directory filtering.
- **Tags & Reusable Saved Segments:** Org-scoped `supporter_tags`, `person_tags`, and `saved_segments` evaluated by one canonical SQL function (`private.segment_matching_people`, strict allowlist, `tag_in_use` `409` guard, financial segment isolation, view-only `include_dnc` toggle)—directly reusable by C2 calling queues and C3a broadcasts.
- **Structured Supporter Profile Fields & Ownership:** First-class typed columns (`ward_precinct`, `preferred_language`, normalized `skills[]`, `availability[]`, `interests[]`), staff-linked `owner_person_id` (auto-cleared on membership removal), `next_action_at`, and `pipeline_stage` (`prospect`, `active`, `leader`, `inactive`), with inline quick-assign on Lapsed rows and Captain Candidates.
- **Full Contactability & Live Suppression Sync:** `do_not_call`, `do_not_contact`, `bad_email`, `bad_phone`, `preferred_contact_method`, plus live `email_suppressions` join; `do_not_contact`/`bad_email` enforced in automated reminders and post-shift follow-ups (preserving transactional RSVP confirmations) while clearing DNC is `admin (aal2)`-only and audited.
- **Finance-Isolated External IDs, Pledge Fulfillment & Reliability:** Dedicated `person_external_ids` table (`van`, `actblue`, `action_network`, `ngp`; `actblue`/`ngp` gated at `aal2` financial access), bidirectional `fulfilled_on` pledge lifecycle with pledged vs. fulfilled summary totals, live distinct-shift reliability signals (`attended_count`, `no_show_count`, `show_rate` with `3+` shift guard), and expanded formula-safe `admin` CSV export.
- Governing spec: [`docs/batch-c1-5-crm-seams-spec.md`](docs/batch-c1-5-crm-seams-spec.md)

### Batch C2 — Relationship Calling Engine & Shift Debrief (Complete)
- **Shared Calling Engine (Versioned Seam for Batch B):** `call_scripts` + archive-only `call_script_versions`, `call_sessions` (`session_type`), atomic `call_queue_items` leases (populated via C1.5 `private.segment_matching_people`, blocking `requires_financial_access` segments from `volunteer_recruitment` even for admins, with 5-minute `heartbeat` extension, org-wide single-lease guard, `not_before` callbacks, 24h no-answer cooldown, and user-deletion lease release), and idempotent `call_results` (`idempotency_key`, `script_version_id`, sanitized `tel:` deep links).
- **Two Relationship Calling Modes (Excluded from Win Plan Voter Totals):** Volunteer Recruitment (`organizer` / `admin`, atomic inline shift RSVP preserving lease on `shift_full` + automatic `staff_only` `outreach_touch` on `answered_*` only) and Candidate Call Time (`admin` or `organizer + can_call_time` at `aal2`, direct RLS isolation via denormalized `session_type`/`script_type` + composite FKs, pledge logging, and one-click `orgs.external_donate_url` copy).
- **Structured Organizer Shift Debriefs & Zero-PII Digest:** `shift_debriefs` (`turnout_vibe`, controlled 11-tag `issue_tags[]` enum, `turf_blockers`, `standout_volunteers`, `general_notes`) feeding aggregate vibe counts, controlled issue-tag counts, and `volunteer_recruitment`-only call metrics into the Weekly Coordinator Digest.
- Governing spec: [`docs/batch-c2-relationship-calling-and-debrief-spec.md`](docs/batch-c2-relationship-calling-and-debrief-spec.md)

### Batch C3a — Data Hygiene, Broadcast Email & `/me` Self-Service (Complete)
- **CSV People Import (`people_imports`):** RFC 4180 parser with UTF-8 BOM stripping, binary/control-byte rejection, 2 MiB / 2,000-row caps, column-mapping wizard, advisory dry-run preview, client `idempotency_key` replay safety, per-row savepoint isolation with closed-enum PII-free `row_errors`, one-way opt-out enforcement across all modes (including `skip_existing`), `merge_overwrite_profile` gated to `admin (aal2)`, and SQL-enforced `actblue`/`ngp` financial access gating.
- **Admin Dedupe & Atomic 15-FK Merge (`merge_supporter_people`):** `admin (aal2)` duplicate candidate finder (`exact_phone` & `same_name_different_email`, capped at 50 pairs) + manual merge by Person ID, side-by-side Merge Drawer with strict `field_overrides` allowlist, active call-lease & portal email mismatch guards, conservative OR-merge on all opt-outs/DNC flags, and org-scoped `person_unsubscribe_aliases` / `person_referral_aliases` continuity across chained merges.
- **Broadcast Email (`broadcast_emails`, `broadcast_sends`):** Draft CRUD & live eligible audience estimator (`saved_segments` or published `events`), safe HTML-escaped Markdown email renderer with Taro Brand Kit layout and `paid_for_by` / `mailing_address` disclosures, self-only rate-limited test-send (5/hr), `admin (aal2)` send with stale draft/segment guards, Cron Phase 4 drain (`15s` budget, `150ms` throttle, 5-min stale lease reclaim, `429` attempt-preserving retry, `23h` cutoff, `25h` PII scrub, cancel race safety), RFC 8058 one-click unsubscribe (`?scope=broadcast` + alias fallback), and idempotent Resend webhook bounce/complaint attribution.
- **Supporter Self-Service (`/app/[orgSlug]/me`):** Allowlisted profile expansion (`phone`, `preferred_language`, `availability`, `interests`, `preferred_contact_method`, independent `reminders_opt_out` & `broadcast_opt_out` toggles with explicit consent copy), `bad_phone` reset only on actual E.164 change, and upcoming confirmed RSVP cancel / reschedule with sibling active shift picker and ICS `CANCEL` / `REQUEST` outbox delivery.
- Governing spec: [`docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md`](docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md)

### Batch C3b — Mobilize/MyCampaign Parity & Free CSV Bridges (Complete)
- **Recurring Events & Shift Waitlists (`event_series`, `shift_waitlist_entries`):** Weekly/biweekly/monthly series (`2..26` occurrences, DST validation, 6-month horizon, idempotent `client_request_id`, detach on individual edits, update/cancel future unstarted events); FIFO shift waitlists with boolean `has_waitlist` on `public_shifts` (never exact counts), anti-line-jumping (`409 shift_waitlist_active`), automatic FIFO promotion on cancel/reschedule/capacity-increase/merge with `waitlist_joined` & `waitlist_promoted` (ICS `REQUEST`) emails, and pre-RSVP waitlist closure on cancellation.
- **Volunteer Host Flow (`event_hosts`, `/h/[token]`):** One-time raw host check-in links (`Referrer-Policy: no-referrer`, `Cache-Control: no-store`, key-version gated, zero third-party scripts), minimal PII roster (no email/phone/notes/cancelled RSVPs), mobile check-in, idempotent walk-in drawer (zero overwrite on existing email), printable sign-in sheet, and offline SVG QR code pointing strictly to the public volunteer event URL.
- **Organizing CRM Beef-Up:** Single-pass engagement ladder (`new`, `signed_up`, `active`, `core_leader`, `lapsed`), lightweight follow-up dates (`next_follow_up_at`, Platform-Admin-redacted `next_follow_up_note`), overdue/today/upcoming/all Follow-Up Queue, `Log Touch + Set Follow-Up` form, idempotent 1-click starter segments, all-or-nothing bulk actions (`add_tags`/`remove_tags`/`assign_owner`/`set_follow_up`, up to 500 people, 20-tag cap rollback), and `Copy personal text` / `Open in Mail` helpers.
- **Evergreen `/[orgSlug]/join`, Personal Share Kit & CSV Bridges:** Turnstile-verified `/join` form with honeypot, dual rate limits, anti-enumeration zero-mutation on existing email, and `join_welcome` outbox drain for net-new supporters; `/app/[orgSlug]/me` Personal Share Kit (lazy `referral_code`, Hub/Join links, offline SVG QR code, aggregate `recruited_count` only — zero peer PII); formula-safe `people.csv` (Standard + Action Network excluding DNC and mapping `broadcast_opt_out` → `unsubscribed`, `bad_email` → `bounced`) and `roster.csv` exports (Platform Admin flat-denied `403`, PII-free `people.exported` audit log); and Action Network CSV import aliases preserving one-way opt-out/`bad_email` flags.
- Governing spec: [`docs/batch-c3b-events-crm-acquisition-spec.md`](docs/batch-c3b-events-crm-acquisition-spec.md)

### Batch C3c — Free-Beta Essentials, Built-In Docs, Subdomains, Smoke-Test Fixes & Pizzazz (Complete — Ready for Free Public Beta)
- **Self-Serve Onboarding, Sample Data Safety & Workspace Lifecycle (`pending_org_signups`, `email_quota_global`, `email_quota_reservations`, `support_messages`, `storage_cleanup_queue`):** Verified two-step self-serve signup (`/get-started`, Turnstile + rate limits + kill switch + email ownership binding via `provision_self_serve_workspace`), canonical hyphen-stripped handle uniqueness & reserved slugs, safe `is_sample` adoption triggers (`clear_workspace_sample_data` removes only untouched rows), global + probationary org fair-use email quota ledger (`95/day` global cap, `35` transactional reserve, `60` broadcast pool, `10/day` new-org cap), unified `active | paused | suspended | deleted` lifecycle barrier releasing never-attempted quota while keeping unsubscribe and RSVP-cancel links working, full chunked workspace snapshot export (secrets excluded, fail-closed), 30-day soft delete with typed-slug confirmation, `/contact`, in-app `Report a problem`, final `/privacy` & `/terms`, and built-in Markdown `/docs` (`content/docs/*.md`).
- **Subdomains, Split Auth, Stealth `/admin` & Read-Only "View as" (`operator_view_sessions`):** Strict host-parsed public subdomain routing in `src/proxy.ts` with tenant-isolated `/api/public/<slug>/...` passthrough, host-only cookies, split `/login` (organizers) & slug-free `/me` (volunteers, anti-enumeration, operational-org multi-campaign picker/switcher), clean `/auth/confirm`, uniform plain `404` stealth `/admin` pages & APIs (with `aal1` step-up), and DB `clock_timestamp()`-verified 30-minute read-only `"View as"` mode blocking mutations & exports (`403`).
- **App Shell Sidebar, Safe Media Uploads, Event Redesign & Smoke-Test/Pizzazz Pass:** 220px left sidebar with mobile drawer, `"Follow-Ups Due"` badge, and zero `/admin` links; server-mediated `taro-public-media` uploads (magic bytes, pixel limits, WebP re-encode, EXIF/GPS strip, create-only `{org_id}/{uuid}.webp`, cleanup queue); Mobilize-style `/[orgSlug]/events/[eventId]` (16:9 hero, static Open in Maps link, 4-button Share/QR strip, accessibility checklist/note, filterable `?tag=` links); C1 Enter-key `<select>` guard, one-screen Calling setup + `end_calling_session` recap + Live Calling upgrades (starter scripts, merge variables, placeholder guard, dialer toggle, `sessionStorage` drafts, authenticated companion QR, sanitized 2-step SMS follow-up, pledge chips); Overview/People/Events/Broadcasts/Import/Duplicates polish + per-activity `due_at`; floating Taro mascot helper, cup empty states, progress pearls, and `prefers-reduced-motion` celebrations.
- **Verification & Backup Runbook:** End-to-end Stage C3c-5 acceptance suite (`stage-c3c-5-acceptance.test.ts`), off-site encrypted Postgres + Storage backup/restore drill runbook (`docs/backup-restore-drill.md`), and full sequential verification gate (`88/88` test files, `343/343` tests).
- Governing spec: [`docs/batch-c3c-beta-essentials-spec.md`](docs/batch-c3c-beta-essentials-spec.md)

### Smoke-Test Fix Sweep & Security/Efficiency Audit (Complete — `d282fab`)
- **Smoke-Test Fix Sweep (Stages 1–10):** Public Turnstile resilience and future-shift filtering, human error contract and shared label maps, two-step destructive confirmations, per-route loading/error states, Taro brand/contrast overhaul, `/request-access` homepage conversion, list-first screens with search/pagination, read-only Platform Admin mode, dirty-state save patterns and email preview/test-send, and metadata/polish sweep.
  - Governing spec: [`docs/taro-smoke-test-fix-spec.md`](docs/taro-smoke-test-fix-spec.md)
- **Security, Efficiency & Stack Audit (`af32250`..`d282fab`):** Upgraded to Next.js 16 (`src/proxy.ts`), Zod 4, and Vitest 5 (`0` npm audit vulnerabilities); enforced per-request nonce-based CSP, Turnstile-first rate limiting, RSC auth caching, lazy MFA factors, non-blocking outbox drain, and single-pass segment counts (migration #15).

---

## Cross-Cutting Design Principle: AI & Experiment Readiness
Every batch from C1.5 onward enforces five schema-level habits so historical data is immediately usable for operational analytics, formal R field experiments, and future zero-retention AI without schema rewrites or PII leakage:
1. **Structural PII Separation:** Keep PII/financial columns strictly separated from analytical columns (`source_code`, `ward_precinct`, `tags`, `disposition`, coded responses, `turnout_vibe`, normalized `top_issues[]`, durations, timestamps).
2. **Append-Only Events + Content Version Provenance:** Record immutable outcomes linked to exact `script_version_id`, `template_version`, and `source_code`.
3. **Pre-Treatment Assignment Rosters:** Randomize before contact (`experiment_assignments`) so ITT and CACE estimates remain unbiased while callers stay blind.
4. **Cluster & Stratification Keys:** Preserve deterministic `household_key`, `precinct`/`ward_precinct`, reliability signals, and source codes as clean blocking/clustering variables.
5. **De-Identified Analytical Export Layer:** All research or AI pipelines read strictly from pseudonymized, non-PII, non-financial projections.

---

## Active & Upcoming Batches (Strictly Linear on `main`)

### 1. Free Public Beta & Batch B — Voter-Universe Phonebanking & Field Experiments (Next)
- Onboard 5–10 grassroots campaigns into free open beta (no pricing gate / no Stripe yet).
- Separate voter universe tables (never mixed into `people`), Scale to Win (STW) bridge, VAN round-trip & retention compliance, full **Field Log** & **Shift Debriefs** integration, address householding & suppression, branching versioned scripts & Training Mode, zero-VoIP mobile caller UX & QR pairing, vote plan / ballot chase / GOTV relational checklist, QA signals & Win Plan auto-feed, and pre-treatment `experiment_assignments` export straight into local R.

### 2. Post-Beta Polish
- Vote Tripling and optional volunteer gamification (streaks/leaderboards) once beta cohorts validate core organizing loops.

### 3. Full Launch & Post-Pricing
- Stripe billing ($50/mo Supported), custom campaign domains, SMS, and API-level integrations (Action Network API, Scale to Win API, VAN round-trip, optional Google Workspace connectors).

---

## Explicitly Deferred / Out of Scope
- **Public Event Discovery Network:** Permanently out of scope (org-branded spaces only).
- **Campaign Donation Payment Processing & FEC/State Compliance Filing:** Permanently out of scope; link out via `orgs.external_donate_url` (Stripe is strictly for Taro's own Supported subscription).
- **Built-In SMS / Telephony / Predictive Dialer:** Click-to-call (`tel:`/`sms:` deep links) and QR pairing first; SMS channel parked pending A2P 10DLC.
- **Native Contact-Sync Relational App (Empower / Reach Style):** Deferred until after Batch B (requires native mobile app, automated voter-file matching, and contact-book privacy governance).
- **Gamification & Custom Role/ACL Matrix:** Keep 3 access tiers + `can_call_time` and clean impact history.
- **Canvass Mapping / Walk Packets & Voter-File Purchase / Phone Append:** Phonebank-first; campaigns supply their own voter files.
- **AI Extraction of Debriefs:** Deferred until after Batch B (structured debrief chips ship in C2/B first, keeping data AI-ready without premature LLM coupling).
- **Meta Ads / Custom Audiences:** Scrapped.
