# Taro — Agent Build Guardrails

## Product Scope & Governing Specs
- **Product:** Supporter relationship management for grassroots electoral and issue campaigns (Free core for everyone, $50/mo Supported plan with human support, consulting add-on).
- **One Core Codebase:** Campaign surfaces stay intact (Win Plan, Call Time, `van`/`actblue`/`action_network`/`ngp` external IDs, `paid_for_by` disclosures). Do not add workspace-mode toggles or reframe product vocabulary away from campaign operations.
- **Active Batch Spec:** `docs/batch-c3a-import-dedupe-broadcast-self-service-spec.md` (v1.1 — Stage C3a-1 complete; next: Stage C3a-2).
- **Baseline Specs:** `docs/v0-build-spec.md`, `docs/batch-a-win-plan-field-log-spec.md`, `docs/batch-d-email-templates-and-followups-spec.md`, `docs/batch-c1-supporter-crm-spec.md`, `docs/batch-c1-5-crm-seams-spec.md`, `docs/batch-c2-relationship-calling-and-debrief-spec.md`, `docs/taro-smoke-test-fix-spec.md`.

## Non-Negotiable Rules
1. **Build one stage at a time on `main`:** Read the frozen spec, present a concise plan and wait for approval, implement and run full verification gates, then stop for review before committing. Do not start the next stage unless asked.
2. **Respect roadmap boundaries:** Never build unspec'd future batches or permanently out-of-scope features:
   - Permanently out of scope: campaign donation payment processing, FEC/state compliance filing, public event discovery network, built-in SMS/Twilio/predictive dialer, and custom ACL matrices. (Stripe is strictly for Taro's own Supported subscription in Launch Essentials.)
   - Deferred until their scheduled batches: self-serve signup/billing (Launch Essentials), recurring events / waitlists / host flow / Action Network CSV import (Batch C3b), and separate voter-file tables (Batch B, post-launch).
3. **All writes go through server API routes + `service_role` RPCs:** `authenticated` has `SELECT`-only RLS on dashboard tables. Never add direct client-side table writes.
4. **RPC, View & Request Security:**
   - Every `SECURITY DEFINER` function in `public` MUST set `SET search_path = pg_catalog, public` and `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`.
   - Non-recursive RLS and SQL helper functions (`is_platform_admin`, `user_org_role`, `can_access_org_financials`, `actor_can_access_org_financials`, `segment_matching_people`) live in the non-exposed `private` schema.
   - Public views (`public_orgs`, `public_events`, `public_shifts`) MUST use `security_invoker = false` and `security_barrier = true`.
   - Request auth refresh and per-request nonce-based CSP live in `src/proxy.ts` (Next.js 16 — do not reintroduce `middleware.ts`).
5. **Token, PII & Copy Safety:**
   - Pre-generate UUIDs and compute versioned HMAC token hashes in Node before calling RPCs.
   - Never log raw emails, phone numbers, or `/m/` / `/unsubscribe/` tokens; never return raw DB/RPC/Zod messages from API routes (always return human sentences under `{ error }`).
   - `npm run db:reset:demo` MUST refuse to run if `NODE_ENV === 'production'` or the target Supabase URL is not localhost.
   - Copy conventions: organizer-facing `"supporter"`, public-facing `"volunteer"`, nav `"People"`, container `"workspace"` (`"organization"` only in Operator Console), brand casing `"Taro"`, US spelling `"canceled/canceling"` in UI/email/ICS (keep DB enum `'cancelled'` untouched), Platform Admin read-only across `/app/[orgSlug]` with banner, light-only theme (`color-scheme: light`).
6. **Verification Gate:** Before finishing any stage, run `npm run db:types` and `npm run db:types:check` (when migrations change), `npm run typecheck`, `npm run lint`, `npm run test:unit`, and all DB/integration tests for the current stage.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
