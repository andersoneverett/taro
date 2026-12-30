import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import {
  HOST_HEADERS,
  mapHostRpcError,
  validateHostTokenRequest,
} from "@/lib/events/host-auth";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { hostCheckInSchema } from "@/lib/validation/rsvp";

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

  const parsed = hostCheckInSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: humanizeZodError(parsed.error, "Please select a valid check-in status."),
        code: "validation_error",
      },
      { status: 400, headers: HOST_HEADERS },
    );
  }

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.rpc("host_update_rsvp_attendance", {
    p_token_hash: guard.tokenHash,
    p_rsvp_id: parsed.data.rsvp_id,
    p_status: parsed.data.status,
  });

  if (error || !data) {
    return mapHostRpcError(error ?? {}, "POST /api/host/[token]/check-in");
  }

  return NextResponse.json(data, { status: 200, headers: HOST_HEADERS });
}
