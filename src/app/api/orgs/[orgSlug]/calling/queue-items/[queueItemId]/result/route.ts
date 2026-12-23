import { randomUUID } from "node:crypto";
import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgFinancialAccess, requireOrgRole } from "@/lib/auth/guards";
import { drainSingleOutboxRow } from "@/lib/email/outbox";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import {
  mapCallingRpcError,
  recordCallResultSchema,
} from "@/lib/validation/calling";

interface RouteContext {
  params: Promise<{ orgSlug: string; queueItemId: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const uuidSchema = z.string().uuid("Invalid queueItemId");

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, queueItemId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  if (!uuidSchema.safeParse(queueItemId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid queueItemId" },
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
        { error: "Invalid JSON body" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Request body must be a JSON object" },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const rawBody = body as Record<string, unknown>;
  if (
    rawBody.queue_item_id !== undefined &&
    rawBody.queue_item_id !== queueItemId
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: "queue_item_id in body must match route parameter",
          issues: [
            {
              field: "queue_item_id",
              message: "Must match route parameter",
            },
          ],
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const parsed = recordCallResultSchema.safeParse({
    ...rawBody,
    queue_item_id: queueItemId,
  });
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: parsed.error.issues[0]?.message ?? "Invalid call result input",
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 422, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: existing, error: loadErr } = await admin
    .from("call_queue_items")
    .select("id, session_id, session_type")
    .eq("id", queueItemId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (loadErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load queue item", code: "internal_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }
  if (!existing) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Call queue item not found", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  if (existing.session_type === "call_time") {
    const finGuard = await requireOrgFinancialAccess(request, {
      orgSlug,
      requireActiveOrg: true,
      allowPlatformAdmin: false,
    });
    if (!finGuard.ok) {
      return withNoStore(finGuard.response);
    }
  }

  let manageTokenId: string | undefined;
  let manageHash: string | undefined;
  let manageKeyVer: number | undefined;

  if (
    parsed.data.rsvp_shift_id &&
    existing.session_type === "volunteer_recruitment"
  ) {
    const env = getServerEnv();
    manageTokenId = randomUUID();
    manageKeyVer = env.TOKEN_SECRET_CURRENT_VERSION;
    manageHash = deriveVersionedToken({
      purpose: "manage",
      keyVersion: manageKeyVer,
      rowId: manageTokenId,
      secrets: env.tokenSecrets,
    }).tokenHash;
  }

  const { data, error } = await admin.rpc("record_call_result", {
    p_org_id: guard.org.id,
    p_actor_user_id: guard.auth.userId,
    p_actor_aal: guard.auth.aal ?? "aal1",
    p_queue_item_id: existing.id,
    p_idempotency_key: parsed.data.idempotency_key,
    p_disposition: parsed.data.disposition,
    p_notes: parsed.data.notes,
    p_callback_at: parsed.data.callback_at ?? undefined,
    p_pledge_amount_cents: parsed.data.pledge_amount_cents ?? undefined,
    p_rsvp_shift_id: parsed.data.rsvp_shift_id ?? undefined,
    p_manage_token_id: manageTokenId,
    p_manage_hash: manageHash,
    p_manage_key_ver: manageKeyVer,
  });

  if (error || !data) {
    const mapped = mapCallingRpcError(error ?? {});
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  const payload = data as {
    status: "recorded" | "duplicate";
    result: Record<string, unknown>;
    outbox_id: string | null;
  };

  if (payload.status === "recorded" && payload.outbox_id) {
    const outboxId = payload.outbox_id;
    after(async () => {
      try {
        await drainSingleOutboxRow(outboxId);
      } catch {
        // Best-effort post-response drain; cron retries any undelivered row.
      }
    });
  }

  return guard.applyCookies(
    NextResponse.json(payload, { status: 200, headers: NO_STORE }),
  );
}
