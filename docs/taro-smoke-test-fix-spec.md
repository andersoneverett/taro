# Taro Smoke-Test Fix Spec — Copy, Brand, Safety & Screen Optimization

**Version:** 1.0
**Status:** Ready to build
**Baseline:** `main` @ `ddde584` (Next.js + Supabase). Additive changes only; no schema migration except Stage 6 if the stored-request option is chosen.
**Source:** `TARO-SMOKE-TEST-FINDINGS-2026-12-22.md` (live public + organizer-portal passes, source audit of all 22 page routes). Finding numbers below refer to that document.
**Invariants (do not break):** existing RLS, RPC-only mutations, MFA rules (admin/platform_admin aal2), anti-enumeration auth copy, scanner-safe `/auth/confirm`, RSVP/manage-token flows. All existing tests stay green; add tests per stage as listed.

## Defaults assumed — Everett to confirm or override before/at build

The spec proceeds on these defaults so no stage blocks on them. Each is a one-line change if overridden.

1. **Person noun:** organizer-facing = "supporter"; public-facing = "volunteer"; nav "People" stays, heading/filters/buttons/empty states align to "supporter." "Contact" only for voter-contact metrics and email/phone fields.
2. **Container noun:** "workspace" in UI; "organization/org" only in platform-admin console. Login heading becomes "Sign in to your workspace."
3. **Brand casing:** "Taro" capitalized in all prose, headings, aria-labels. Wordmark lockup per Taro Brand Kit Space (source of truth for logo, palette hexes, type).
4. **Spelling:** US "canceled/canceling" throughout UI and email.
5. **Platform-admin model:** read-only everywhere under `/app/[orgSlug]` (including Events, Settings, Team — viewable, not redirected), edits only via membership. Every PA view labeled "Viewing in read-only Platform Admin mode."
6. **Request-access (Stage 6):** form emails Everett via Resend; no account creation, no new table.
7. **Pricing copy:** Everett supplies price/plan values; until then the section is retitled and states invite-only pilot terms without a number (Stage 6).

---

## Stage 1 — Public-facing breakage (findings 5, 6, 8)

1.1 Turnstile on public RSVP form: correct sitekey per environment (env var, documented in `.env.example`). If the widget fails to load or the key is missing/invalid, hide the widget and show no error box; RSVP submission behavior in that state follows the existing server-side verification result with a human error message (Stage 2 contract). No third-party error UI ever renders inside the form.
1.2 Public org page lists only events with at least one future, non-ended shift under "Upcoming volunteer events." Ended shifts do not render as options on the public event page or RSVP form. An event whose shifts have all ended does not appear in the public list.
1.3 Seed/demo data (`npm run db:reset:demo`): fixed sensible dates/times (daytime shifts, weekday names matching actual dates, no holidays), hero/example copy date weekday verified against the year shown. Seeded org has no live Donate button to a placeholder URL (donate URL empty or clearly demo), and no form field is pre-filled with a fake phone/email as its value (placeholder attribute only).
1.4 Email sender: if the from-address env is unset, sending fails loudly (error logged + surfaced in admin/health surface); `"Taro <noreply@example.com>"` is never used as a sender.

**Acceptance:** RSVP page with Turnstile key removed renders cleanly with no error box; public list excludes an event whose last shift ended yesterday; fresh `db:reset:demo` produces daytime shifts with correct weekday labels and no placeholder donate link; unset sender env produces a loud failure, zero mail from example.com.

## Stage 2 — Human errors and labels (findings 9, 10)

2.1 Error contract: every API route returns `{ error: <human sentence> }`; raw DB/RPC/Zod messages are logged server-side only, never returned. Clients render `error` verbatim only under this contract. Validation messages state the rule in user terms and units the form uses (e.g. percents, not fractions; "Enter a phone number like 202-555-0123," not E.164). Zod defaults replaced with custom messages everywhere user-reachable.
2.2 Label maps: all enum/status/role values render through shared label maps (extend `src/lib/ui/format.ts`); no raw enum reaches JSX. Covers event type/visibility/status, RSVP status, session status, member role, org status, pipeline stage, disposition, activity type — in organizer UI, supporter portal (`/me`), public pages, and CSV-adjacent UI. Dropdown options use the same labels.
2.3 Dev-speak sweep: replace in all user-visible copy — `aal2`/`TOTP` → "authenticator app (2FA)" (one term app-wide); `audit_log`/`org_id`/`contact_email`/`confirm_resend`/template keys/RFC references → plain descriptions or removal; "IANA timezone"/raw `America/New_York` → friendly zone name ("Eastern Time") via a timezone label map, with a timezone dropdown (friendly names) in Settings and admin console; "DST-safe," "authenticated-only," "dashboard-only," "immutable version," "DNC," "suppressed," "Duplicate +7d" → plain equivalents ("Duplicate next week," "Do not contact," "Email blocked (bounce/complaint)" with one-line explanation where first used).
2.4 Terminology application per Defaults 1–4: supporter/volunteer split, workspace container, "Taro" casing, US spelling, lazy plurals fixed ("Shift(s)" → proper pluralization), "Contactability" → "Contact preferences," digest renamed consistently (one name in subject, heading, settings, unsubscribe), pledge term unified, "Weekly Coordinator Digest" renamed to match its actual recipient or recipient clarified in copy.
2.5 Copy fixes: homepage fragment completed; "the event fills itself, then shows up" rewritten; reminders copy states channel (email); magic-link copy mentions expiry + check spam; "Accountless RSVPs" → "No-account RSVPs"; Win Plan/Field Log/Calling jargon defined in one plain line where first used (win number, buffer, support IDs, attendances, captain criterion → "Future shift captains"); dashboard jargon cluster rewritten ("Live rate fallback active," "rolling 14d," etc.); "Find a shift near you" relabeled to match destination; MFA copy states who needs it (admins, platform operators, Call Time access).

**Acceptance:** grep of `src/` user-visible strings finds no raw enum labels, `aal2`, `audit_log`, `org_id`, `contact_email`, `confirm_resend`, `E.164`, `IANA`, `DST-safe`, `(s)` plurals, or "cancelled"; forced API/DB errors on public RSVP, manage-link, and three organizer screens render human sentences; unit tests cover label maps and error mapping fallthrough (unknown error → generic human message, raw logged).

## Stage 3 — Destructive-action safety (finding 11)

3.1 One shared two-step inline confirm component (manage-RSVP pattern): first click arms, second confirms; confirm label is verb+object and names the consequence where external effects follow ("Cancel event — emails 12 volunteers," "Reset template — your custom copy is deleted," "Reset MFA — removes their authenticator," "Rotate link — previously shared links stop working").
3.2 Apply to: cancel event, cancel shift, remove team member, role change (confirm on change, not instant), delete tag (replace bare "×" with labeled button, ≥44px target), delete segment, delete debrief, delete activity, remove external ID, template reset, suspend org, reset MFA, referral rotate/revoke. Existing good patterns (typed-slug org delete, two-step person delete, bulk no-show) stay.
3.3 Event detail defaults to Roster/Check-In tab; Edit is a tab, Cancel Event lives in a danger zone at the bottom of Edit with Stage 3.1 confirm; duplicate offset input labeled ("days later").
3.4 Team screen: Remove disabled for the sole admin with tooltip/reason; roles carry one-line permission descriptions; member rows show name, invite status, last active; Call Time toggle visible where copy references it, with explanation where granted.
3.5 "Cancel" means abort in dialogs ("Discard changes" where edits exist) and never the destructive action itself; bare "Save"/"Confirm"/"Create" labels replaced with verb+object app-wide.

**Acceptance:** every destructive action above requires the two-step confirm; cancel-event confirm states volunteer email count; sole-admin Remove is disabled with reason; event detail lands on Roster.

## Stage 4 — Loading and error states (finding 12)

4.1 `loading.tsx` (skeleton matching page layout) for every `/app/[orgSlug]/*` segment, `/admin`, `/app`, public org/event pages.
4.2 Pages check query `error` explicitly: on failure render an error state ("Couldn't load events — retry") visually distinct from the empty state; never default failed queries to `[]`. Applies to events, calling, admin, public org data, and every page destructuring `{ data }` today.
4.3 Public org/event data loaded once per request (dedupe `generateMetadata` + page fetch).
4.4 Empty states gain the action that fills them where one exists (e.g. Calling empty → "Create a calling session"; Captain Candidates → criterion in plain words). Overview Win Plan card state reconciles with actual Win Plan configuration (no "locked" card over configured numbers).

**Acceptance:** simulated query failure on Events/People/Admin/public org renders error state, not empty state; navigation shows skeleton immediately; public page issues one data load per request (verified in logs/tests).

## Stage 5 — Brand, color, contrast (findings 1–4, should-fix brand/color)

5.1 Logo assets rebuilt from Taro Brand Kit Space: outlined type (no live `<text>`), no detached period, tight viewBoxes (no dead canvas), one primary cup asset with approved variants (primary, reversed/cream for purple surfaces, powered-by). Straw/accent hex verified against kit sage; cream verified against kit; code tokens updated to kit values if diverged. Root/mascot SVGs removed from `public/brand/` (or moved out of public path); reversed variants transparent, no baked rectangle. Single favicon source wired once.
5.2 Lockup application: same lockup header/footer/login; portal shell shows cup + wordmark with text-labeled workspaces link; mark on purple surfaces uses reversed/cream variant or contrasting disc; homepage mark repetitions reduced (hero + one section max), no hand-recreated stacked lockup; Powered-by attribution on public org/event, manage-RSVP, supporter portal, and emails (logo image in email header/footer using existing art), removed from Taro's own homepage footer.
5.3 Semantic color tokens: define success/warning/danger/info + primary-action tokens; status badges, feedback banners, filter pills, and chips render through shared badge/banner components keyed by meaning. One primary-action color app-wide (homepage CTAs, login submit, portal saves align); green reserved for success; "No-Show," "cancelled," draft/completed, amber meanings unified per status map. Default-palette sprawl (`purple-*`, `sky-*`, gray/neutral split) eliminated from components; duplicate alias system (`--taro-*` vs `--brand-*`) collapsed to one; dead `@theme` utilities either used or removed.
5.4 Contrast fixes: white-on-amber-600 pill, neutral-500 full-shift label, white-on-sage Attended, green eyebrows on cream, gray helper on lavender, placeholder text, disabled-button legibility — all ≥ WCAG AA at rendered size. Border token darkened or inputs/cards get a second affordance meeting 3:1 non-text contrast.
5.5 Org `brand_color`: contrast floor enforced at save (reject/warn below AA against its text pairing), `getContrastInk` applied at every org-color surface, Settings gains color picker + swatch + live preview of public header/button, logo upload with preview (URL field retained), and "Preview public page" link. Portal header uses org logo when set, initial as fallback.

**Acceptance:** logo renders identically with webfonts blocked; Powered-by badge legible at footer size; no purple-on-purple mark anywhere; grep finds no `purple-*`/`sky-*` component classes and one token vocabulary; contrast checks pass for listed pairings; pale org color cannot be saved into an invisible header.

## Stage 6 — Homepage conversion (finding 7)

6.1 Primary CTA for logged-out visitors: "Request access" → `/request-access` form (name, email, organization, race/office, message). Submission emails Everett via Resend (Default 6), shows confirmation copy, rate-limited, Turnstile-protected with Stage 1.1 graceful failure. Sign-in demoted to secondary/header link; sign-in appears once in hero area maximum; CTA visual hierarchy matches priority.
6.2 Hero example card links to a seeded demo event page (public, RSVP form visible; submission on demo org either disabled with "Demo — RSVPs are not saved" notice or saved to demo org only — Everett picks; default: notice + disabled submit).
6.3 "Why pay for it" section: pricing block with Everett-supplied values (Default 7 until supplied: retitle + invite-only pilot terms, no invented numbers). Audience named concretely (city council, school board, county, issue campaigns) in who-it's-for copy. Homepage mentions calling, CRM, email templates/digest, supporter portal in feature copy.
6.4 Header: persistent slim header or scrollspy that resets at top; anchor landings show navigation. Footer gains privacy, terms, contact links (pages exist; privacy/terms content Everett-approved before publish). `/login` gains footer, text back-home link, and help copy for missing magic link (expiry, spam, resend). Supporter-access sign-in gets a UI entry point (login page + public org page) using existing endpoint and anti-enumeration copy.

**Acceptance:** logged-out visitor can request access end-to-end (email received, confirmation shown); example card reaches a working demo event page; no page shows sign-in as the only action; footer links resolve.

## Stage 7 — List-first screens and scale (finding 15, should-fix screens)

7.1 Events, Field Log, Calling hub, People: list/directory first; creation forms behind "+ New" button/dialog or tab (People Add Supporter modal pattern). Events gains search + status filter (upcoming/past/cancelled) and date on every card; new-shift defaults to next sensible daytime slot. Debriefs split into a tab. People tag/segment management collapsed or tabbed; filters collapsed behind a Filters toggle with active-filter summary.
7.2 Pagination/search: events, calling sessions/scripts, admin orgs, team members, public org events. Silent caps removed or surfaced ("Showing latest 50 — load more"): debriefs, `/me` RSVPs/activities (upcoming derived from all future RSVPs, not latest-50), calling target-event dropdown (searchable).
7.3 Overview: metric cards link to their screens; Quick Actions deduplicated against nav and complete (Calling/Emails/Debriefs per role); slug/timezone developer metadata replaced with copyable public URL. Check-In: check-in actions primary, Export demoted, roster search present, walk-in form reachable without scrolling past roster. People table: Delete moved to row menu/profile danger zone, phones/dates formatted, sort + pagination visible.
7.4 Duplicated forms unified: one event form component for create/edit (same labels), one shift-row editor, one owner+next-action widget, shared error/feedback banner, shared badge maps (Stage 5.3). Accessibility: all labels associated (`htmlFor`/wrapping), calling-hub fields labeled (not placeholder-only), modals Escape + focus trap, decorative marks `aria-hidden`, touch targets ≥44px on check-in, roster, nav, and destructive controls.

**Acceptance:** Events page shows dated event list above the fold with create behind a button; no list silently truncates; label-association audit passes; check-in actions usable one-handed at 44px targets.

## Stage 8 — Platform-admin model (finding 13)

8.1 Per Default 5: PA can view every org screen read-only (Events, Event detail, Settings, Team included — no silent redirects); all mutating controls hidden or disabled with reason in PA view, including Win Plan and Email templates; in-page "Viewing in read-only Platform Admin mode" banner on every org screen. Organizer/admin nav asymmetry resolved: Emails reachable consistently for both roles with read-only state labeled. Operator console one name everywhere; no literal "/admin" link text. Suspended-org banner lists all disabled capabilities accurately.

**Acceptance:** PA opens a client's Events/Settings/Team read-only with banner; no PA edit path exists without membership; nav labels identical across roles with state labeled.

## Stage 9 — Save patterns and email tooling (finding 14, should-fix)

9.1 Dirty-state tracking with unsaved-changes warning (navigation + template switch + tab switch) on supporter profile, email templates, event edit, Win Plan. Supporter profile consolidated to one save pattern (single Save for profile fields, or clearly scoped section saves with enabled/disabled states explained); "Save Notes" scope matches its label. External IDs demoted below contact/activity info.
9.2 Email settings: template preview with sample data, test-send to org contact, variable reference list, chips insert at cursor. Automation copy in plain language (suppression explained once). Status semantics fixed: pipeline stage reflects actual activity (attended ≠ prospect), Show Rate hidden or "—" at zero RSVPs with denominator stated, "Fulfilled $0" neutral not success, profile status labels unambiguous. Calling: numeric field labeled, disabled Create explains why, two modes (recruitment vs Call Time) separated or explained in one line each, empty state gives next step.

**Acceptance:** switching templates with unsaved edits prompts; profile save state always legible; template preview renders with sample data and test-send delivers; zero-RSVP person shows no 0% show rate.

## Stage 10 — Polish sweep

Per-page `<title>` for all app/login/mfa/admin routes; Title Case vs sentence case convention applied; error/404 copy humanized; `font-black` weights loaded or classes corrected; mono font token defined or usage removed; mark aspect ratios unsquashed; manifest completed (start_url/scope/description, icon set aligned); dark-mode decision implemented or explicitly documented as light-only including email meta; CSV filenames humanized and headers documented; ICS/email subject and unsubscribe wording unified; address-privacy label unified between create/edit.

**Acceptance:** every route has a distinct title; polish items verified by grep/visual pass; full test suite green; smoke test re-run (public + portal) shows Stages 1–9 findings closed.

---

## Out of scope

New features beyond Stage 6 request-access; schema changes beyond Stage 6 option; mobile layout redesign (untested — separate pass); invite/sign-in email copy rewrite beyond branding (Stage 5.2); pricing values (Everett supplies); privacy/terms legal content (Everett approves).
