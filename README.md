# Taro

Powered by Taro: multi-tenant volunteer event & shift operations platform built for local and down-ballot campaigns. Volunteer events, made friendly.

- **Spec of Record:** [`docs/v0-build-spec.md`](docs/v0-build-spec.md)
- **Agent Guardrails:** [`AGENTS.md`](AGENTS.md)

## Stage 1 Prompt (for Antigravity)
> Read `AGENTS.md` and `docs/v0-build-spec.md`. Implement **Stage 1 only**: Next.js (App Router, strict TypeScript), `.env.example` + Zod startup env check, Supabase CLI migrations (all 16 tables, composite FKs, `private` RLS helpers, `public_orgs`/`public_events`/`public_shifts` views with `security_barrier` and `taken_spots`, explicit grants, triggers), `npm run db:reset:demo` (localhost-guarded, `@example.com` demo data), CI typegen check, and Stage 1 automated tests. Stop once Stage 1 tests pass—do not start Stage 2.
