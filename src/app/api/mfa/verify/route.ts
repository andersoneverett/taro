import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { postLoginDestination, resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseRouteClient } from "@/lib/supabase/server";
import { totpCodeSchema } from "@/lib/validation/org";

const verifySchema = z.object({
  factorId: z.string().uuid().optional(),
  code: totpCodeSchema,
  next: z.string().optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return applyCookies(
      NextResponse.json(
        { error: "Authentication required", code: "unauthenticated" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return applyCookies(
      NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const parsed = verifySchema.safeParse(rawBody);
  if (!parsed.success) {
    return applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid verification input" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  let factorId = parsed.data.factorId;
  if (!factorId) {
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const verified = (factors?.totp ?? []).find((f) => f.status === "verified");
    if (!verified) {
      return applyCookies(
        NextResponse.json(
          { error: "No verified authenticator factor found", code: "no_factor" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
    factorId = verified.id;
  }

  const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({
    factorId,
    code: parsed.data.code,
  });

  if (verifyError) {
    return applyCookies(
      NextResponse.json(
        { error: "Invalid verification code. Please try again." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const authState = await resolveAuthState(supabase);
  const redirectTo = authState
    ? postLoginDestination(authState, parsed.data.next)
    : "/app";

  return applyCookies(
    NextResponse.json(
      { ok: true, aal: authState?.aal ?? "aal2", redirectTo },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
