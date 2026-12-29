# Taro

Supporter relationship management for grassroots electoral and issue campaigns.

> **North Star:** Every campaign has two true objectives—**(1) get votes**, and **(2) raise money to build capacity for getting votes**. Taro turns campaign spreadsheets into tracked field operations, a unified supporter capacity pool, and honest operational insights—without bloating into campaign donation processing or FEC/state compliance filing.
> **Business Model:** Free for everyone · **$50/mo Supported** (human support via Stripe) · **Consulting** add-on.

## Core Capabilities

- **Multi-Tenant Foundation & Security:** Strict Row Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`), zero client-side table writes (`service_role`-only `SECURITY DEFINER` RPCs), per-request nonce-based CSP (`src/proxy.ts`), immutable `audit_log`, and a 3-tier access model (`admin` with `aal2` TOTP MFA, `organizer` with optional `can_call_time` gated at `aal2` on financial surfaces, and passwordless `supporter` accounts via server-only `person_accounts`).
- **Events, Shifts & Public RSVPs:** Branded public event/shift signup pages with zero login wall, organizer check-in workflows, scanner-safe magic links (`/auth/confirm`, `/m/[token]`, `/unsubscribe/[token]`), ICS calendar invites/cancellations, and Resend email delivery with 24h/2h reminders.
- **Win Plan & Field Log:** Goal pacing, Turnout Scenarios, Needs Attention alerts, check-in to field-log handoff, and formula-safe CSV exports.
- **Engagement Templates & Weekly Digest:** Editable per-workspace email templates, automated post-shift follow-ups, 25-hour PII payload scrubbing, and a zero-PII Monday Weekly Coordinator Digest.
- **Supporter CRM:** Unified supporter profiles and timelines, first-touch source & referral attribution, tags, reusable SQL-evaluated saved segments, contactability & suppression sync, and finance-isolated external IDs (`van`, `actblue`, `action_network`, `ngp`) + pledge tracking.
- **Relationship Calling & Shift Debriefs:** Versioned scripts, atomic 5-minute queue leases, Volunteer Recruitment calling (with inline shift RSVP), Candidate Call Time (finance-isolated with external donate link handoff), and structured organizer shift debriefs.
- **In Progress (Batch C3a):** CSV People Import, Admin Dedupe & Atomic Merge, opted-in Broadcast Email, and `/me` Supporter Self-Service (Stage C3a-1 database schema & RPCs complete).

## Tech Stack

- **Framework:** Next.js 16 (App Router, `src/proxy.ts`, React 19, strict TypeScript)
- **Styling:** Tailwind CSS 4
- **Database & Auth:** Supabase Postgres, Supabase Auth, Supabase CLI migrations
- **Validation & Email:** Zod 4, Resend, Unified/Remark/Rehype
- **Testing:** Vitest 5 (unit + live local Postgres/PostgREST integration suites)

## Local Development

### Prerequisites

- Node.js 22+
- Docker Desktop (for local Supabase)

### Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the local Supabase stack:
   ```bash
   npx supabase start
   ```

3. Create `.env.local` from `.env.example` and populate the local Supabase keys printed by `npx supabase status`:
   ```bash
   cp .env.example .env.local
   ```

4. Apply migrations and seed localhost demo data:
   ```bash
   npx supabase db reset --local
   npm run db:reset:demo
   ```

5. Start the development server:
   ```bash
   npm run dev
   ```

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Production build |
| `npm run typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `npm run lint` | Run ESLint |
| `npm run db:types` | Regenerate `src/lib/supabase/database.types.ts` from local migrations |
| `npm run db:types:check` | Verify generated DB types match local schema |
| `npm run db:reset:demo` | Seed localhost-only `@example.com` demo data |
| `npm run test` | Run full Vitest suite |
| `npm run test:unit` | Run unit tests only |
| `npm run test:db` | Run database tests only |

## Documentation

- [`ROADMAP.md`](ROADMAP.md) — Shipped milestones and upcoming batches
- [`CHANGELOG.md`](CHANGELOG.md) — Release and stage history
- [`AGENTS.md`](AGENTS.md) — Engineering and security guardrails
- [`docs/`](docs/) — Build specifications for V0.1, Batch A, Batch D, Batch C1, Batch C1.5, Batch C2, and Batch C3a
