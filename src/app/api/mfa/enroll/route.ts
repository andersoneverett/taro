import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseRouteClient } from "@/lib/supabase/server";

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

  const { data: existingFactors, error: listError } =
    await supabase.auth.mfa.listFactors();
  if (listError) {
    return applyCookies(
      NextResponse.json(
        { error: "Failed to check existing MFA factors" },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const verifiedTotp = (existingFactors?.totp ?? []).filter(
    (f) => f.status === "verified",
  );
  if (verifiedTotp.length > 0) {
    return applyCookies(
      NextResponse.json(
        { error: "Authenticator app is already enrolled", code: "already_enrolled" },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  // Remove stale unverified TOTP factors so reloading setup works cleanly.
  const staleUnverified = (existingFactors?.all ?? []).filter(
    (f) => f.factor_type === "totp" && f.status === "unverified",
  );
  for (const stale of staleUnverified) {
    await supabase.auth.mfa.unenroll({ factorId: stale.id });
  }

  const { data: enrolled, error: enrollError } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "AllPolitics Authenticator",
  });

  if (enrollError || !enrolled) {
    return applyCookies(
      NextResponse.json(
        { error: enrollError?.message ?? "Failed to enroll TOTP factor" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  return applyCookies(
    NextResponse.json(
      {
        factorId: enrolled.id,
        qrCode: enrolled.totp.qr_code,
        secret: enrolled.totp.secret,
        uri: enrolled.totp.uri,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
