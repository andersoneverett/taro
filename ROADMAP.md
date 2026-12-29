# Taro Roadmap

> **Positioning:** Supporter relationship management for grassroots electoral and issue campaigns.
> **North Star:** A campaign has two true objectives—**(1) get votes**, and **(2) raise money to build capacity for getting votes**. Taro turns campaign spreadsheets into tracked field operations, a unified supporter capacity pool, and honest operational & causal insights—without bloating into campaign donation processing or FEC/state compliance filing.
> **Business Model:** Free for everyone · **$50/mo Supported** (human support via Stripe) · **Consulting** as the higher-level add-on. One core codebase—all campaign surfaces stay intact.

---

## Shipped on `main` (15 Migrations · 38 Public Tables · 77 `SECURITY DEFINER` RPCs · 31 Unit Test Files)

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

### 1. Batch C3a — Data Hygiene, Broadcast Email & `/me` Self-Service (In Progress — Stage C3a-1 Complete)
Governing spec: [`docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md`](docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md) (v1.1)
- **CSV People Import:** Column-mapping UI, duplicate detection on email/phone/external ID, merge-or-skip resolution per row, source code applied to import, and import summary report.
- **Admin Dedupe / Merge Tool:** Merge two `people` rows, atomically repointing all 15 FKs plus unsubscribe and referral alias tables with full `audit_log`.
- **Broadcast Email:** Opted-in org updates only, sent to a C1.5 Saved Segment or event attendee list via the cron Phase 4 drain, honoring `broadcast_opt_out`, `email_suppressions`, RFC 8058 one-click unsubscribe, and `paid_for_by` / `mailing_address` disclosures where applicable, with test-send and per-send delivery/bounce/complaint counts.
- **Supporter Self-Service (`/me`):** Allow supporters to update phone, availability, interests, language, and contact preferences, plus cancel/reschedule upcoming RSVPs.
- **Remaining stages:** C3a-2 (Import & Dedupe APIs) → C3a-3 (Broadcast APIs, Cron Phase 4, Unsubscribe Scope & Webhook) → C3a-4 (`/me` APIs & all C3a UI) → C3a-5 (Acceptance & Closeout).

### 2. Launch Essentials (Next After C3a — Pre-Pilot Gate)
- **Self-Serve Signup & Workspace Onboarding:** Campaign self-signup flow, initial workspace setup, and guided first-run checklist.
- **Stripe Billing for Supported ($50/mo):** Subscription checkout, customer portal, and webhook sync strictly for Taro's optional $50/mo human-support tier (core product remains free for everyone).
- **Legal & Pricing Copy:** Final `/privacy`, `/terms`, and transparent Free / $50/mo Supported / Consulting pricing copy on the marketing site.
- **Workspace Lifecycle Controls:** Full workspace data export, pause/archive, and self-service delete with safety guards.

### 3. Pilot & Public Launch
- **Invite-Only Beta:** Onboard **5–10 real grassroots electoral and issue campaigns** right after Launch Essentials; tighten UX and reliability from live usage.
- **Public Launch:** Open self-serve signup publicly on `main` (GitHub backup + Vercel production deployment).

### 4. Batch C3b — Events Power Pack, Relational Share Kit, Funnel Reporting & Action Network Import
- **Duplicate & Recurring Events:** Duplicate an event with shifts; recurring event series with per-instance edit/cancel and series-level RSVP reporting.
- **Shift Waitlist:** Waitlist signup when a shift hits capacity, ordered auto-promotion when a spot opens, confirmation email, and expiry window.
- **Host Flow & Personal Share Kit (`/me`):** Supporter-submitted event/host request with admin approval, house-party guests linked to host `people` row, plus a web-native **Personal Share Kit** on `/me` giving every supporter their `referral_code` link, campaign-written `sms:` / Web Share templates, and friend-RSVP conversion counts.
- **Funnel Reporting:** RSVP → attended → repeat → captain/donor conversion by source, referral, event, and organizer; shift fill rate and show rate by event type.
- **Action Network CSV Import:** First-class Action Network export mapping preset and field normalization built on C3a's import pipeline.

### 5. Batch B — Voter Outreach (Phonebank-First) & Experiment Seam (Post-Launch)
- **Separate Voter Universe Tables:** Voter records never live in `people`; conversion (volunteer, donor, yard sign, endorsement) links/creates a `people` row and writes a `supporter_activities` record.
- **VAN Round-Trip & Retention Compliance:** CSV voter-file ingestion with column mapping, license attestation, hard-deletion date per import, VANID preservation, and VAN-append export with survey-question mapping.
- **Universe, Householding & Queue Controls:** Address householding (one-contact-per-household default), precinct/ward/party/vote history, phone quality, suppression (moved, deceased, DNC, already-voted), voter-timezone calling hours, and turf assignment.
- **Branching Versioned Scripts & Training Mode:** Multi-page branching script graph (`{{field}}` substitution, coded survey responses, vote plan), immutable script versions, and Training Mode on test contacts.
- **Zero-VoIP Caller Experience & QR Pairing:** Mobile-first caller page with `tel:`/`sms:` deep links, desktop-to-cell QR pairing, text templates, one-contact-at-a-time disclosure, expiring shift-bound caller invites, and edit/undo last result.
- **Vote Plan, Ballot Chase & GOTV Relational Checklist:** Vote-plan capture, early/mail ballot chase lists, already-voted refresh removal, plus a private supporter **"Friends to Reach" GOTV checklist** on `/me` (never added to campaign cold-call queues unless the friend opts in).
- **QA Signals & Win Plan Auto-Feed:** QA anomaly signals (short calls, straight-lining, contact-rate outliers) and `UNION ALL` into `get_win_plan_aggregates`.
- **Single-Blind Experiment Seam (`platform_admin`):** Pre-treatment `experiment_assignments` (voter, household, or precinct unit), blind variant script routing, and pseudonymized CSV export straight into local R for formal causal inference.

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
