# AllPolitics Roadmap

> **North Star:** A campaign has two true objectives—**(1) get votes**, and **(2) raise money to build capacity for getting votes**. AllPolitics turns campaign spreadsheets into tracked field operations, a unified supporter capacity pool, and honest operational & causal insights—without bloating into payment processing or FEC/state compliance filing.

---

## Shipped on `main` (48/48 Test Files · 135/135 Tests · 11 Migrations)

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
- `supporter_activities` (`yard_sign`, `house_party`, `donation_pledge`, `endorsement`, `outreach_touch`, `custom`) with strict in-RPC financial isolation and `donation_pledge` excluded from field engagement/lapsed calculations.
- Upgraded `/app/[orgSlug]/people` CRM directory with distinct-person breakdowns and live org-local `Lapsed (30d+)` filter (zero extra cron jobs), `/app/[orgSlug]/people/[personId]` unified timeline, and `/app/[orgSlug]/me` Supporter "Your Impact" portal.
- Governing spec: [`docs/batch-c1-supporter-crm-spec.md`](docs/batch-c1-supporter-crm-spec.md)

---

## Upcoming Batches (Target: 4–5 Stages Each)

### Batch C2 — Relationship Calling & Shift Debrief (Next)
- **Shared Calling Engine:** `scripts`, `call_sessions` (with `session_type` seam), atomic `call_queue_items` leases (with `not_before` callback scheduling and automatic lease expiry), and `call_results` using click-to-call (`tel:`) deep links.
- **Two Relationship Calling Flavors (on `people`, excluded from Win Plan voter contact totals):**
  - **Volunteer Recruitment Calls** (`organizer` / `admin`): invite supporters into upcoming shifts and log directly to the CRM timeline.
  - **Candidate Call Time** (`admin` or `organizer + can_call_time` at `aal2`): donor/prospect call lists and pledge tracking linking to `orgs.external_donate_url` (zero payment processing or FEC compliance).
- **CRM & Field Operations Additions:**
  - `people.do_not_call` flag (distinct from email `reminders_opt_out`) and lightweight supporter tags for slicing call lists.
  - Structured organizer **Shift Debrief / Field Notes** (top voter issues heard, turf blockers, standout volunteers) feeding an upgraded Weekly Coordinator Digest / Field Brief.

### Batch C3 — Supporter Experience Polish & Data Hygiene
- Personal goals, starter milestones/badges, and gentle action-ladder nudges on `/app/[orgSlug]/me`.
- `admin`-only **Merge Duplicate Supporters** tool (repointing `rsvps`, `supporter_activities`, and `call_results`).
- Optional ActBlue / WinRed CSV importer to reconcile `donation_pledge` records without live payment integrations.

### Batch B — Voter Contact, Operational Analytics & Native AI Co-Pilot
- **Voter Contact (`session_type = 'voter_outreach'`):** Plugs into the C2 calling engine, adds a flexible CSV voter-list column mapper (supporting VAN / PDI / L2 / state files with `precinct` and `household_key`), one-click **"Promote to Supporter"** on the Call Page, and `UNION ALL` into `get_win_plan_aggregates`.
- **Campaign-Facing Operational Analytics:** Contact rate by session/script, Support ID rate, calls per volunteer hour, and Win Plan pace impact.
- **Native Call-Page AI Co-Pilot (Replaces Chrome Extension for Native Calling):** Curated org **Campaign Brief / Knowledge Base** (stances, issue Q&As, voting dates — zero voter PII) queried via an instant Call-Page sidebar lookup.
- **In-App PII-Scrubbed Issue & Sentiment Tracking:** Server-side zero-retention LLM extraction on scrubbed call/debrief notes (zero PII sent to cloud APIs) powering live top-issues and sentiment trends inside AllPolitics.

### Operator-Only Single-Blind Field Experiments (`platform_admin`)
- Deterministic hash-based cluster randomizer (porting Taro's `Randomizer.gs` with household/precinct clustering and stratum balance reporting).
- Runs silently behind normal campaign operations (zero campaign UI, preventing peeking or single-blind contamination; covered by onboarding terms).
- Exports clean, de-identified CSV snapshots straight into local R for formal causal inference (cluster-robust SEs, randomization inference, covariate-adjusted treatment effects).

---

## Parked or Explicitly Out of Scope
- **SMS Channel (Parked):** Viable later as a focused add-on for opt-in supporter & team operational alerts (2h shift reminders, location changes) once A2P 10DLC Brand + Campaign Registration is worth taking on. Schema is already SMS-ready (`people.phone`, `sms_consent`, `channel` dedupe keys).
- **Embedded VoIP / Twilio Dialer (Deferred):** Click-to-call (`tel:`) ships first; calling engine is decoupled so embedded VoIP can swap in later as a Dial-button upgrade.
- **Chrome Extension Co-Pilot (Deferred):** Native Call-Page Co-Pilot replaces it for AllPolitics calling; only reconsider an extension if a client must dial inside external tools (OpenVPB / VAN).
- **Meta Ads / Custom Audiences (Scrapped):** Political-ad API restrictions and compliance overhead outweigh value.
- **Payment Processing & FEC/State Compliance Filing (Out of Scope):** Permanently out of scope; link out via `orgs.external_donate_url`.
