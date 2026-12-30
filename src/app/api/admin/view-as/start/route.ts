import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { humanizeZodError } from "@/lib/api/errors";
import { requirePlatformAdmin } from "@/lib/auth/guards";
import { startOperatorViewSession } from "@/lib/auth/operator-view";

const startViewAsSchema = z
  .object({
    target_org_id: z.string().uuid("Please provide a valid workspace ID."),
    target_user_id: z.string().uuid().nullable().optional(),
    reason: z
      .string({ message: "A reason is required to start View As mode." })
      .trim()
      .min(3, "Reason must be at least 3 characters.")
      .max(240, "Reason must be 240 characters or fewer."),
  })
  .strict();

export async function POST(request: NextRequest): Promise<NextResponse> {
  const guard = await requirePlatformAdmin(request);
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please send a valid JSON request body.", code: "validation_error" },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const parsed = startViewAsSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error: humanizeZodError(parsed.error, "Invalid View As request."),
          code: "validation_error",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const result = await startOperatorViewSession({
    operatorUserId: guard.auth.userId,
    operatorAal: guard.auth.aal,
    targetOrgId: parsed.data.target_org_id,
    targetUserId: parsed.data.target_user_id ?? null,
    reason: parsed.data.reason,
  });

  if (!result.ok) {
    return guard.applyCookies(
      NextResponse.json(
        { error: result.error, code: result.code },
        { status: result.status, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { session: result.session },
      { status: 201, headers: { "Cache-Control": "no-store" } },
    ),
  );
}
