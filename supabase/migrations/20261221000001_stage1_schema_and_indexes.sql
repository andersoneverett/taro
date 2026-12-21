-- Stage 1 Migration 1: Schema, Composite FKs, Constraints, and Indexes
-- Governing spec: docs/v0-build-spec.md Section 5 (V0.1 — 16 tables)

CREATE SCHEMA IF NOT EXISTS private;

-- ---------------------------------------------------------------------------
-- 1. orgs
-- ---------------------------------------------------------------------------
CREATE TABLE public.orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  logo_url text CHECK (logo_url IS NULL OR logo_url ~ '^https://'),
  brand_color text NOT NULL DEFAULT '#5B3E8C' CHECK (brand_color ~ '^#[0-9A-Fa-f]{6}$'),
  timezone text NOT NULL,
  external_donate_url text CHECK (external_donate_url IS NULL OR external_donate_url ~ '^https://'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  suspended_at timestamptz,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orgs_slug_format_check CHECK (slug ~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$'),
  CONSTRAINT orgs_slug_reserved_check CHECK (
    slug NOT IN (
      'admin',
      'app',
      'api',
      'auth',
      'login',
      'logout',
      'm',
      'manage',
      'unsubscribe',
      'health',
      'webhooks',
      'events',
      'public',
      'static',
      'assets',
      '_next',
      'robots',
      'sitemap'
    )
  )
);

-- ---------------------------------------------------------------------------
-- 2. org_private_settings
-- ---------------------------------------------------------------------------
CREATE TABLE public.org_private_settings (
  org_id uuid PRIMARY KEY REFERENCES public.orgs(id) ON DELETE CASCADE,
  contact_email text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. platform_admins (global)
-- ---------------------------------------------------------------------------
CREATE TABLE public.platform_admins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 4. memberships
-- ---------------------------------------------------------------------------
CREATE TABLE public.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'organizer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, org_id)
);

-- ---------------------------------------------------------------------------
-- 5. events
-- ---------------------------------------------------------------------------
CREATE TABLE public.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  event_type text NOT NULL CHECK (event_type IN ('canvass', 'phonebank', 'meeting', 'training', 'fundraiser', 'other')),
  location_type text NOT NULL CHECK (location_type IN ('in_person', 'virtual', 'hybrid')),
  address_text text,
  address_public boolean NOT NULL DEFAULT true,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'unlisted')),
  status text NOT NULL CHECK (status IN ('draft', 'published', 'cancelled')),
  host_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);

-- ---------------------------------------------------------------------------
-- 6. event_private_details
-- ---------------------------------------------------------------------------
CREATE TABLE public.event_private_details (
  event_id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  join_url text CHECK (join_url IS NULL OR join_url ~ '^https://'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 7. shifts
-- ---------------------------------------------------------------------------
CREATE TABLE public.shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  org_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  capacity integer CHECK (capacity IS NULL OR capacity > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  sequence integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  UNIQUE (id, org_id),
  UNIQUE (id, event_id, org_id)
);

-- ---------------------------------------------------------------------------
-- 8. people (ID pre-generated in Node for versioned HMAC derivation)
-- ---------------------------------------------------------------------------
CREATE TABLE public.people (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  first_name text NOT NULL,
  last_name text NOT NULL,
  email text NOT NULL CHECK (email = lower(email)),
  phone text,
  reminders_opt_out boolean NOT NULL DEFAULT false,
  sms_consent boolean NOT NULL DEFAULT false,
  unsubscribe_key_version smallint NOT NULL DEFAULT 1,
  unsubscribe_token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, org_id)
);

CREATE UNIQUE INDEX people_org_email_idx ON public.people (org_id, lower(email));

-- ---------------------------------------------------------------------------
-- 9. email_suppressions (global)
-- ---------------------------------------------------------------------------
CREATE TABLE public.email_suppressions (
  email text PRIMARY KEY CHECK (email = lower(email)),
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'complaint')),
  suppressed_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 10. rsvps
-- ---------------------------------------------------------------------------
CREATE TABLE public.rsvps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  event_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  person_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('confirmed', 'cancelled', 'attended', 'no_show')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (shift_id, event_id, org_id) REFERENCES public.shifts(id, event_id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  UNIQUE (id, org_id)
);

CREATE UNIQUE INDEX rsvps_active_shift_person_idx
  ON public.rsvps (shift_id, person_id)
  WHERE status <> 'cancelled';

-- ---------------------------------------------------------------------------
-- 11. event_manage_tokens (ID pre-generated in Node for versioned HMAC derivation)
-- ---------------------------------------------------------------------------
CREATE TABLE public.event_manage_tokens (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL,
  event_id uuid NOT NULL,
  person_id uuid NOT NULL,
  key_version smallint NOT NULL DEFAULT 1,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 12. email_outbox
-- ---------------------------------------------------------------------------
CREATE TABLE public.email_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  person_id uuid NOT NULL,
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (
    kind IN (
      'confirm',
      'confirm_resend',
      'rsvp_changed',
      'rsvp_cancelled',
      'shift_changed',
      'shift_cancelled',
      'event_cancelled'
    )
  ),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 0,
  claim_expires_at timestamptz,
  provider_message_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY (person_id, org_id) REFERENCES public.people(id, org_id) ON DELETE CASCADE,
  FOREIGN KEY (event_id, org_id) REFERENCES public.events(id, org_id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 13. reminder_sends
-- ---------------------------------------------------------------------------
CREATE TABLE public.reminder_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL,
  rsvp_id uuid NOT NULL,
  shift_starts_at timestamptz NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email')),
  kind text NOT NULL CHECK (kind IN ('24h', '2h')),
  status text NOT NULL DEFAULT 'claimed' CHECK (
    status IN ('claimed', 'sent', 'failed', 'unknown')
  ),
  attempt_count smallint NOT NULL DEFAULT 1,
  claim_expires_at timestamptz NOT NULL,
  provider_message_id text,
  last_error text,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY (rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE CASCADE,
  UNIQUE (rsvp_id, shift_starts_at, channel, kind)
);

-- ---------------------------------------------------------------------------
-- 14. notification_log (column-scoped SET NULL preserves org_id on rsvp delete)
-- ---------------------------------------------------------------------------
CREATE TABLE public.notification_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  rsvp_id uuid,
  channel text NOT NULL CHECK (channel IN ('email')),
  kind text NOT NULL CHECK (
    kind IN (
      'confirm',
      'confirm_resend',
      'rsvp_changed',
      'rsvp_cancelled',
      'shift_changed',
      'shift_cancelled',
      'event_cancelled',
      '24h',
      '2h'
    )
  ),
  provider_message_id text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (rsvp_id, org_id) REFERENCES public.rsvps(id, org_id) ON DELETE SET NULL (rsvp_id)
);

-- ---------------------------------------------------------------------------
-- 15. rate_limits (global)
-- ---------------------------------------------------------------------------
CREATE TABLE public.rate_limits (
  key text PRIMARY KEY,
  count integer NOT NULL,
  window_expires_at timestamptz NOT NULL
);

-- ---------------------------------------------------------------------------
-- 16. audit_log (survives org deletion with org_id = NULL)
-- ---------------------------------------------------------------------------
CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid REFERENCES public.orgs(id) ON DELETE SET NULL,
  actor_user_id uuid,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Required Performance Indexes
-- ---------------------------------------------------------------------------
CREATE INDEX shifts_event_starts_idx ON public.shifts (event_id, starts_at);
CREATE INDEX rsvps_shift_status_idx ON public.rsvps (shift_id, status);
CREATE INDEX events_org_status_vis_idx ON public.events (org_id, status, visibility);
CREATE INDEX shifts_active_starts_idx ON public.shifts (starts_at) WHERE status = 'active';
CREATE INDEX rsvps_confirmed_shift_idx ON public.rsvps (shift_id) WHERE status = 'confirmed';
CREATE INDEX email_outbox_pending_idx
  ON public.email_outbox (status, claim_expires_at, created_at)
  WHERE status IN ('pending', 'claimed', 'failed');
CREATE INDEX event_manage_tokens_event_person_idx
  ON public.event_manage_tokens (event_id, person_id, created_at DESC);
