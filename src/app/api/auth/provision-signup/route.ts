import { NextResponse, type NextRequest } from "next/server";
import { humanizeZodError } from "@/lib/api/errors";
import { getServerEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  hashSignupEmail,
  provisionSignupSchema,
} from "@/lib/signup/pending-signup";
import {
  createSupabaseAdminClient,
  createSupabaseRouteClient,
} from "@/lib/supabase/server";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest): Promise<NextResponse> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user || !user.email) {
    return applyCookies(
      NextResponse.json(
        { error: "Please sign in and confirm your email first.", code: "unauthenticated" },
        { status: 401, headers: NO_STORE },
      ),
    );
  }

  // Tightening #2: Require verified email confirmation before provisioning.
  if (!user.email_confirmed_at) {
    return applyCookies(
      NextResponse.json(
        { error: "Please confirm your email address before creating a workspace.", code: "email_not_confirmed" },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const parsed = provisionSignupSchema.safeParse(body);
  if (!parsed.success) {
    return applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Invalid signup confirmation details."),
          code: "validation_error",
        },
        { status: 400, headers: NO_STORE },
      ),
    );
  }

  const env = getServerEnv();
  const admin = createSupabaseAdminClient();
  const { data: pending } = await admin
    .from("pending_org_signups")
    .select("id, email_hash")
    .eq("id", parsed.data.pending_signup_id)
    .maybeSingle();

  if (!pending) {
    return applyCookies(
      NextResponse.json(
        { error: "Pending signup not found.", code: "not_found" },
        { status: 404, headers: NO_STORE },
      ),
    );
  }

  // Tightening #2: Ownership binding — verified user's salted email hash MUST match pending row.
  const callerEmailHash = hashSignupEmail(user.email, env.RATE_LIMIT_SALT);
  if (callerEmailHash !== pending.email_hash) {
    return applyCookies(
      NextResponse.json(
        {
          error: "This signup belongs to a different email address.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  const { data, error } = await admin.rpc("provision_self_serve_workspace", {
    p_user_id: user.id,
    p_pending_signup_id: parsed.data.pending_signup_id,
    p_client_request_id: parsed.data.client_request_id,
    p_payload_hash: parsed.data.payload_hash,
  });

  if (error || !data) {
    logger.error("provision_self_serve_workspace RPC failed", {
      route: "POST /api/auth/provision-signup",
      pg_code: error?.code ?? "unknown",
      message: error?.message ?? "unknown",
    });
    if (error?.message?.includes("payload_hash_mismatch")) {
      return applyCookies(
        NextResponse.json(
          { error: "Signup details did not match the original request.", code: "payload_hash_mismatch" },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.message?.includes("pending_signup_expired")) {
      return applyCookies(
        NextResponse.json(
          { error: "This signup link has expired. Please start again.", code: "expired" },
          { status: 410, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "23505") {
      return applyCookies(
        NextResponse.json(
          { error: "That workspace handle is already taken.", code: "slug_taken" },
          { status: 409, headers: NO_STORE },
        ),
      );
    }
    if (error?.code === "42501") {
      return applyCookies(
        NextResponse.json(
          { error: "Email confirmation is required before creating a workspace.", code: "forbidden" },
          { status: 403, headers: NO_STORE },
        ),
      );
    }
    return applyCookies(
      NextResponse.json(
        { error: "Could not finish creating your workspace right now.", code: "server_error" },
        { status: 500, headers: NO_STORE },
      ),
    );
  }

  const result = data as {
    org_id: string;
    slug: string;
    has_sample_data: boolean;
    replayed: boolean;
  };
  return applyCookies(
    NextResponse.json(result, {
      status: result.replayed ? 200 : 201,
      headers: NO_STORE,
    }),
  );
}
