# AllPolitics — Agent Build Guardrails

Governing specification: `docs/v0-build-spec.md` (V0.1).

## Non-Negotiable Rules
1. **Build one stage at a time** (Section 10 of `docs/v0-build-spec.md`). Stop after the requested stage's automated tests pass; do not start the next stage unless asked.
2. **Never build deferred Roadmap features** (Section 9): no `host` role, no waitlists, no broadcasts, no CSV import, no SMS/Twilio, no recurrence engine, no 5-min step-up re-auth, no voter-file tables.
3. **All writes go through server API routes + `service_role` RPCs:** `authenticated` has `SELECT`-only RLS on dashboard tables. Never add direct client-side table writes.
4. **RPC & View Security:**
   - Every `SECURITY DEFINER` function in `public` MUST set `SET search_path = pg_catalog, public` and `REVOKE ALL ... FROM PUBLIC, anon, authenticated; GRANT EXECUTE ... TO service_role;`.
   - Non-recursive RLS helper functions (`is_platform_admin`, `user_org_role`) live in the non-exposed `private` schema with `EXECUTE` granted to `authenticated`.
   - Public views (`public_orgs`, `public_events`, `public_shifts`) MUST use `security_invoker = false` and `security_barrier = true`.
5. **Token & PII Safety:**
   - Pre-generate UUIDs and compute versioned HMAC token hashes in Node before calling RPCs.
   - Never log raw emails, phone numbers, or `/m/` / `/unsubscribe/` tokens.
   - `npm run db:reset:demo` MUST refuse to run if `NODE_ENV === 'production'` or the target Supabase URL is not localhost.
6. **Verification Gate:** Before finishing any stage, run `supabase gen types typescript` (when migrations change), `tsc --noEmit`, and all tests for the current stage.
