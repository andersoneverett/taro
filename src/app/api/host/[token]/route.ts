import { NextResponse, type NextRequest } from "next/server";
import {
  HOST_HEADERS,
  mapHostRpcError,
  validateHostTokenRequest,
} from "@/lib/events/host-auth";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ token: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { token } = await context.params;
  const guard = await validateHostTokenRequest(request, token);
  if (!guard.ok) {
    return guard.response;
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("get_host_event_roster", {
    p_token_hash: guard.tokenHash,
  });

  if (error || !data) {
    return mapHostRpcError(error ?? {}, "GET /api/host/[token]");
  }

  return NextResponse.json(data, { status: 200, headers: HOST_HEADERS });
}
