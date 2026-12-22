# AllPolitics Changelog

All notable milestones shipped on `main` in chronological order (newest first).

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
