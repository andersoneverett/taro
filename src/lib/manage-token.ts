import { getServerEnv } from "@/lib/env";
import { renderSanitizedMarkdown } from "@/lib/markdown";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { hashRawToken, isKeyVersionAllowed } from "@/lib/tokens";

export type ManageTokenErrorReason =
  | "invalid"
  | "revoked"
  | "expired"
  | "unavailable";

export interface ManageShiftItem {
  id: string;
  starts_at: string;
  ends_at: string;
  capacity: number | null;
  status: string;
  sequence: number;
  taken_spots: number;
}

export interface ManageRsvpItem {
  id: string;
  shift_id: string;
  status: string;
}

export type ManageTokenContextResult =
  | { ok: false; reason: ManageTokenErrorReason }
  | {
      ok: true;
      tokenId: string;
      tokenHash: string;
      keyVersion: number;
      org: {
        id: string;
        name: string;
        slug: string;
        brand_color: string;
        timezone: string;
      };
      event: {
        id: string;
        title: string;
        description_html: string;
        event_type: string;
        location_type: string;
        address_text: string | null;
        join_url: string | null;
        status: string;
        host_name: string | null;
      };
      person: {
        id: string;
        first_name: string;
      };
      shifts: ManageShiftItem[];
      rsvps: ManageRsvpItem[];
    };

const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;

export async function resolveManageTokenContext(
  rawToken: string,
): Promise<ManageTokenContextResult> {
  if (!rawToken || rawToken.trim().length < 8) {
    return { ok: false, reason: "invalid" };
  }

  const tokenHash = hashRawToken(rawToken.trim());
  const minVersion = getServerEnv().TOKEN_SECRET_MIN_VERSION;
  const admin = createSupabaseAdminClient();

  const { data: tokenRow } = await admin
    .from("event_manage_tokens")
    .select("id, org_id, event_id, person_id, key_version, token_hash")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (!tokenRow) {
    return { ok: false, reason: "invalid" };
  }

  if (!isKeyVersionAllowed(tokenRow.key_version, minVersion)) {
    return { ok: false, reason: "revoked" };
  }

  const [{ data: org }, { data: event }, { data: person }, { data: shifts }, { data: rsvps }] =
    await Promise.all([
      admin
        .from("orgs")
        .select("id, name, slug, brand_color, timezone, status")
        .eq("id", tokenRow.org_id)
        .maybeSingle(),
      admin
        .from("events")
        .select(
          "id, title, description, event_type, location_type, address_text, status, host_name, event_private_details(join_url)",
        )
        .eq("id", tokenRow.event_id)
        .eq("org_id", tokenRow.org_id)
        .maybeSingle(),
      admin
        .from("people")
        .select("id, first_name")
        .eq("id", tokenRow.person_id)
        .eq("org_id", tokenRow.org_id)
        .maybeSingle(),
      admin
        .from("shifts")
        .select("id, starts_at, ends_at, capacity, status, sequence")
        .eq("event_id", tokenRow.event_id)
        .eq("org_id", tokenRow.org_id)
        .order("starts_at", { ascending: true }),
      admin
        .from("rsvps")
        .select("id, shift_id, person_id, status")
        .eq("event_id", tokenRow.event_id)
        .eq("org_id", tokenRow.org_id)
        .in("status", ["confirmed", "attended", "no_show"]),
    ]);

  if (!org || org.status !== "active" || !event || !person) {
    return { ok: false, reason: "unavailable" };
  }

  const shiftRows = shifts ?? [];
  if (shiftRows.length === 0) {
    return { ok: false, reason: "expired" };
  }

  const maxEndsAtMs = Math.max(
    ...shiftRows.map((s) => Date.parse(s.ends_at)),
  );
  if (Date.now() > maxEndsAtMs + SEVENTY_TWO_HOURS_MS) {
    return { ok: false, reason: "expired" };
  }

  const activeRsvps = rsvps ?? [];
  const takenByShift = new Map<string, number>();
  for (const r of activeRsvps) {
    takenByShift.set(r.shift_id, (takenByShift.get(r.shift_id) ?? 0) + 1);
  }

  const personActiveRsvps = activeRsvps
    .filter((r) => r.person_id === person.id)
    .map((r) => ({ id: r.id, shift_id: r.shift_id, status: r.status }));

  const priv = Array.isArray(event.event_private_details)
    ? event.event_private_details[0]
    : event.event_private_details;

  const descriptionHtml = await renderSanitizedMarkdown(event.description);

  return {
    ok: true,
    tokenId: tokenRow.id,
    tokenHash: tokenRow.token_hash,
    keyVersion: tokenRow.key_version,
    org: {
      id: org.id,
      name: org.name,
      slug: org.slug,
      brand_color: org.brand_color,
      timezone: org.timezone,
    },
    event: {
      id: event.id,
      title: event.title,
      description_html: descriptionHtml,
      event_type: event.event_type,
      location_type: event.location_type,
      address_text: event.address_text,
      join_url: priv?.join_url ?? null,
      status: event.status,
      host_name: event.host_name,
    },
    person: {
      id: person.id,
      first_name: person.first_name,
    },
    shifts: shiftRows.map((s) => ({
      ...s,
      taken_spots: takenByShift.get(s.id) ?? 0,
    })),
    rsvps: personActiveRsvps,
  };
}
