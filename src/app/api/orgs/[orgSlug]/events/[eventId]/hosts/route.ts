import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import {
  requireOrgRole,
  requireOrgRoleOrPlatformAdmin,
} from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { createEventHostSchema } from "@/lib/validation/rsvp";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid();

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRoleOrPlatformAdmin(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: false,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(eventId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid event ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: event } = await admin
    .from("events")
    .select("id")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!event) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Event not found.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  // Explicitly exclude token_hash and key_version from organizer list responses.
  const { data: rows, error } = await admin
    .from("event_hosts")
    .select(
      "id, event_id, person_id, expires_at, revoked_at, last_used_at, walkin_count, created_at, people(first_name, last_name)",
    )
    .eq("org_id", guard.org.id)
    .eq("event_id", eventId)
    .order("created_at", { ascending: false });

  if (error) {
    logger.error("Failed to list event hosts", {
      route: "GET /api/orgs/[orgSlug]/events/[eventId]/hosts",
      pg_code: error.code,
    });
    return guard.applyCookies(
      NextResponse.json(
        { error: "Unable to load event hosts right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const hosts = (rows ?? []).map((row) => {
    const person = Array.isArray(row.people) ? row.people[0] : row.people;
    return {
      id: row.id,
      event_id: row.event_id,
      person_id: row.person_id,
      first_name: person?.first_name ?? "",
      last_name: person?.last_name ?? "",
      expires_at: row.expires_at,
      revoked_at: row.revoked_at,
      last_used_at: row.last_used_at,
      walkin_count: row.walkin_count,
      created_at: row.created_at,
    };
  });

  return guard.applyCookies(
    NextResponse.json({ hosts }, { status: 200, headers: NO_STORE }),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(eventId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid event ID.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = createEventHostSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(
            parsed.error,
            "Please select a valid supporter for this host link.",
          ),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const hostId = randomUUID();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const derived = deriveVersionedToken({
    purpose: "host_checkin",
    keyVersion,
    rowId: hostId,
    secrets: env.tokenSecrets,
  });

  const expiresAt =
    parsed.data.expires_at ??
    new Date(Date.now() + 30 * 86_400_000).toISOString();

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("create_event_host", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_host_id: hostId,
    p_event_id: eventId,
    p_person_id: parsed.data.person_id,
    p_token_hash: derived.tokenHash,
    p_key_version: derived.keyVersion,
    p_expires_at: expiresAt,
  });

  if (error || !data) {
    logger.error("create_event_host RPC failed", {
      route: "POST /api/orgs/[orgSlug]/events/[eventId]/hosts",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });

    if (error?.code === "P0002") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Event or supporter not found.", code: "not_found" },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "22023") {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please choose a future expiration date.", code: "validation_error" },
          { status: 400, headers: NO_STORE },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not create host link right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const baseUrl = env.APP_BASE_URL.replace(/\/+$/, "");
  const hostUrl = `${baseUrl}/h/${derived.rawToken}`;

  return guard.applyCookies(
    NextResponse.json(
      {
        host: data,
        token: derived.rawToken,
        host_url: hostUrl,
      },
      { status: 201, headers: NO_STORE },
    ),
  );
}
