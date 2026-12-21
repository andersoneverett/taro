-- Stage 1 Migration 2: Defense-in-depth triggers
-- Governing spec: docs/v0-build-spec.md Section 5

-- ---------------------------------------------------------------------------
-- 1. Validate orgs.timezone against pg_catalog.pg_timezone_names
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.validate_org_timezone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_timezone_names tz
    WHERE tz.name = NEW.timezone
  ) THEN
    RAISE EXCEPTION 'Invalid IANA timezone: %', NEW.timezone
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_orgs_validate_timezone
  BEFORE INSERT OR UPDATE OF timezone ON public.orgs
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_org_timezone();

-- ---------------------------------------------------------------------------
-- 2. Prevent removing, demoting, or moving an org's last remaining admin
--    Allows cascading deletes from public.orgs (parent row no longer exists).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.prevent_removing_last_org_admin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_org_exists boolean;
  v_remaining_admins integer;
BEGIN
  IF OLD.role <> 'admin' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.role = 'admin' AND NEW.org_id = OLD.org_id THEN
    RETURN NEW;
  END IF;

  -- Lock parent org row to serialize concurrent admin removals/demotions.
  -- If the org row is already gone, this delete is cascading from DELETE FROM orgs.
  PERFORM 1
  FROM public.orgs
  WHERE id = OLD.org_id
  FOR UPDATE;

  v_org_exists := FOUND;
  IF NOT v_org_exists THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  SELECT count(*)::int INTO v_remaining_admins
  FROM public.memberships m
  WHERE m.org_id = OLD.org_id
    AND m.role = 'admin'
    AND m.id <> OLD.id;

  IF v_remaining_admins = 0 THEN
    RAISE EXCEPTION 'Cannot remove or demote the last remaining admin for org %', OLD.org_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_memberships_prevent_last_admin
  BEFORE UPDATE OR DELETE ON public.memberships
  FOR EACH ROW
  EXECUTE FUNCTION private.prevent_removing_last_org_admin();

-- ---------------------------------------------------------------------------
-- 3. Maintain updated_at timestamps
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_org_private_settings_updated_at
  BEFORE UPDATE ON public.org_private_settings
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_events_updated_at
  BEFORE UPDATE ON public.events
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_event_private_details_updated_at
  BEFORE UPDATE ON public.event_private_details
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();

CREATE TRIGGER trg_rsvps_updated_at
  BEFORE UPDATE ON public.rsvps
  FOR EACH ROW
  EXECUTE FUNCTION private.touch_updated_at();
