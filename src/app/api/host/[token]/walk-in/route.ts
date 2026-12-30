import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { getServerEnv } from "@/lib/env";
import {
  HOST_HEADERS,
  mapHostRpcError,
  validateHostTokenRequest,
} from "@/lib/events/host-auth";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { hostWalkInSchema } from "@/lib/validation/rsvp";

interface RouteContext {
  params: Promise<{ token: string }>;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { token } = await context.params;
  const guard = await validateHostTokenRequest(request, token);
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Please send a valid JSON request body.", code: "validation_error" },
      { status: 400, headers: HOST_HEADERS },
    );
  }

  const parsed = hostWalkInSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: humanizeZodError(parsed.error, "Please check the walk-in details and try again."),
        code: "validation_error",
      },
      { status: 400, headers: HOST_HEADERS },
    );
  }

  const env = getServerEnv();
  const personId = randomUUID();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const unsubToken = deriveVersionedToken({
    purpose: "unsubscribe",
    keyVersion,
    rowId: personId,
    secrets: env.tokenSecrets,
  });

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("host_record_walkin", {
    p_token_hash: guard.tokenHash,
    p_shift_id: parsed.data.shift_id,
    p_idempotency_key: parsed.data.idempotency_key,
    p_person_id: personId,
    p_unsub_hash: unsubToken.tokenHash,
    p_unsub_key_ver: keyVersion,
    p_first_name: parsed.data.first_name,
    p_last_name: parsed.data.last_name,
    p_email: parsed.data.email,
    p_phone: parsed.data.phone ?? undefined,
  });

  if (error || !data) {
    return mapHostRpcError(error ?? {}, "POST /api/host/[token]/walk-in");
  }

  const result = data as { replayed?: boolean };
  return NextResponse.json(data, {
    status: result.replayed ? 200 : 201,
    headers: HOST_HEADERS,
  });
}
