import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import { getServerEnv } from "@/lib/env";
import {
  mapImportRpcError,
  parseImportRequestPayload,
  withTransientPgRetry,
} from "@/lib/people/csv-import";
import type { Json } from "@/lib/supabase/database.types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  const parsed = await parseImportRequestPayload(request, {
    requireIdempotencyKey: true,
  });
  if (!parsed.ok) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error, code: parsed.code },
        { status: parsed.status, headers: NO_STORE },
      ),
    );
  }

  if (
    parsed.conflictMode === "merge_overwrite_profile" &&
    guard.role !== "admin"
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Only workspace admins with MFA enabled can overwrite existing supporter profiles.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const preparedRows = parsed.rows.map(({ row, meta }) => {
    const personId = randomUUID();
    const unsub = deriveVersionedToken({
      purpose: "unsubscribe",
      keyVersion: env.TOKEN_SECRET_CURRENT_VERSION,
      rowId: personId,
      secrets: env.tokenSecrets,
    });

    if (meta.rawRowInvalid) {
      return null;
    }

    return {
      ...row,
      // Trigger SQL constraint_violation on oversized/invalid array items cleanly
      ...(meta.skillsInvalid ? { skills: ["x".repeat(41)] } : {}),
      ...(meta.availabilityInvalid ? { availability: ["x".repeat(41)] } : {}),
      ...(meta.interestsInvalid ? { interests: ["x".repeat(41)] } : {}),
      person_id: personId,
      unsubscribe_token_hash: unsub.tokenHash,
      unsubscribe_key_version: unsub.keyVersion,
    };
  });

  const admin = createSupabaseAdminClient();
  const rpcResult = await withTransientPgRetry(() =>
    admin.rpc("import_people_batch", {
      p_org_id: guard.org.id,
      p_actor_user_id: guard.auth.userId,
      p_actor_aal: guard.auth.aal ?? "aal1",
      p_idempotency_key: parsed.idempotencyKey!,
      p_filename: parsed.filename,
      p_conflict_mode: parsed.conflictMode,
      ...(parsed.defaultSourceCode !== null
        ? { p_default_source_code: parsed.defaultSourceCode }
        : {}),
      p_applied_tag_ids: parsed.appliedTagIds,
      p_rows: preparedRows as unknown as Json,
    }),
  );

  if (rpcResult.error || !rpcResult.data) {
    const mapped = mapImportRpcError(
      rpcResult.error ?? {},
      "POST /api/orgs/[orgSlug]/people/import",
    );
    return guard.applyCookies(
      NextResponse.json(
        { error: mapped.error, code: mapped.code },
        { status: mapped.status, headers: NO_STORE },
      ),
    );
  }

  // Action Network bridge: persist bad_email=true one-way on valid non-errored bounced rows
  // (never clearing existing bad_email=true or opt-outs).
  const importRecord = rpcResult.data as {
    row_errors?: Array<{ row?: number }>;
    created_count?: number;
    merged_count?: number;
  };
  const erroredRows = new Set(
    (Array.isArray(importRecord.row_errors) ? importRecord.row_errors : [])
      .map((e) => e.row)
      .filter((n): n is number => typeof n === "number"),
  );
  const bouncedEmails = [
    ...new Set(
      parsed.rows
        .map((r, idx) => ({ row: r.row, rowNumber: idx + 1 }))
        .filter(
          ({ row, rowNumber }) =>
            row.bad_email === true &&
            row.email &&
            !erroredRows.has(rowNumber),
        )
        .map(({ row }) => row.email.toLowerCase()),
    ),
  ];
  if (
    bouncedEmails.length > 0 &&
    ((importRecord.created_count ?? 0) > 0 ||
      (importRecord.merged_count ?? 0) > 0)
  ) {
    await admin
      .from("people")
      .update({ bad_email: true })
      .eq("org_id", guard.org.id)
      .in("email", bouncedEmails)
      .eq("bad_email", false);
  }

  return guard.applyCookies(
    NextResponse.json(
      { import: rpcResult.data },
      { status: 200, headers: NO_STORE },
    ),
  );
}
