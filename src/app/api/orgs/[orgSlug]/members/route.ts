import { NextResponse, type NextRequest } from "next/server";
import { humanizeApiError, humanizeZodError } from "@/lib/api/errors";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  InviteConflictError,
  inviteOrAddOrgMember,
} from "@/lib/auth/invite";
import { listEnrichedOrgMembers } from "@/lib/members";
import { inviteMemberSchema } from "@/lib/validation/org";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

export async function GET(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: false, // Read-only allowed while suspended
  });
  if (!guard.ok) {
    return guard.response;
  }

  const { members, error } = await listEnrichedOrgMembers(guard.org.id);
  if (error) {
    return guard.applyCookies(
      NextResponse.json(
        { error },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  return guard.applyCookies(
    NextResponse.json(
      { members },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    ),
  );
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return guard.applyCookies(
      NextResponse.json({ error: "Invalid request body." }, { status: 400 }),
    );
  }

  const parsed = inviteMemberSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: humanizeZodError(parsed.error, "Please check the invite details.") },
        { status: 400 },
      ),
    );
  }

  try {
    const result = await inviteOrAddOrgMember({
      orgId: guard.org.id,
      email: parsed.data.email,
      role: parsed.data.role,
      actorUserId: guard.auth.userId,
    });
    return guard.applyCookies(NextResponse.json({ member: result }, { status: 201 }));
  } catch (err: unknown) {
    if (err instanceof InviteConflictError) {
      return guard.applyCookies(
        NextResponse.json({ error: err.message, code: "already_member" }, { status: 409 }),
      );
    }
    if (err instanceof Error && err.name === "InviteQuotaExceededError") {
      return guard.applyCookies(
        NextResponse.json({ error: err.message, code: "quota_exceeded" }, { status: 429 }),
      );
    }
    const mapped = humanizeApiError(err, {
      route: "POST /api/orgs/[orgSlug]/members",
      fallbackMessage: "We couldn't send that invitation right now. Please try again.",
    });
    return guard.applyCookies(
      NextResponse.json({ error: mapped.error }, { status: mapped.status }),
    );
  }
}
