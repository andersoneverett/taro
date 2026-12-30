import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/auth/guards";
import { endOperatorViewSession } from "@/lib/auth/operator-view";

const endViewAsSchema = z
  .object({
    session_id: z.string().uuid().optional(),
  })
  .strict();

export async function POST(request: NextRequest): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown = {};
  const raw = await request.text();
  if (raw.trim().length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      return guard.applyCookies(
        NextResponse.json(
          { error: "Please send a valid JSON request body.", code: "validation_error" },
          { status: 400, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
  }

  const parsed = endViewAsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Invalid session ID.", code: "validation_error" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const result = await endOperatorViewSession({
    operatorUserId: guard.auth.userId,
    sessionId: parsed.data.session_id,
  });

  return guard.applyCookies(
    NextResponse.json(result, { status: 200, headers: { "Cache-Control": "no-store" } }),
  );
}
