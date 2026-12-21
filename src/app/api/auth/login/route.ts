import { NextResponse, type NextRequest } from "next/server";
import { logger } from "@/lib/logger";
import { createSupabaseEphemeralAnonClient } from "@/lib/supabase/server";
import { emailSchema } from "@/lib/validation/org";

const GENERIC_SUCCESS_MESSAGE =
  "If an account exists for that email, a sign-in link has been sent.";

export async function POST(request: NextRequest): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400 },
    );
  }

  const parsed = emailSchema.safeParse(
    typeof body === "object" && body !== null && "email" in body
      ? (body as { email?: unknown }).email
      : undefined,
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid email address" },
      { status: 400 },
    );
  }

  const anon = createSupabaseEphemeralAnonClient();
  const { error } = await anon.auth.signInWithOtp({
    email: parsed.data,
    options: { shouldCreateUser: false },
  });

  if (error) {
    // Do NOT leak whether the email exists. Log only scrubbed error metadata.
    logger.warn("signInWithOtp returned an error", {
      code: error.code,
      status: error.status,
    });
  }

  return NextResponse.json(
    { ok: true, message: GENERIC_SUCCESS_MESSAGE },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
