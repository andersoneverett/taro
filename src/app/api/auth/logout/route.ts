import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseRouteClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const { supabase, applyCookies } = createSupabaseRouteClient(request);
  await supabase.auth.signOut();
  return applyCookies(
    NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
