import { NextResponse, type NextRequest } from "next/server";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  InviteConflictError,
  inviteOrAddOrgMember,
} from "@/lib/auth/invite";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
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

  const admin = createSupabaseAdminClient();
  const [{ data: members, error }, { data: capRows, error: capErr }] =
    await Promise.all([
      admin.rpc("list_org_members", {
        p_org_id: guard.org.id,
      }),
      admin
        .from("memberships")
        .select("id, can_call_time")
        .eq("org_id", guard.org.id),
    ]);

  if (error || capErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Failed to load members" },
        { status: 500, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const capMap = new Map(
    (capRows ?? []).map((row) => [row.id, Boolean(row.can_call_time)]),
  );

  return guard.applyCookies(
    NextResponse.json(
      {
        members: (members ?? []).map((member) => ({
          ...member,
          can_call_time: capMap.get(member.membership_id) ?? false,
        })),
      },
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
      NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }),
    );
  }

  const parsed = inviteMemberSchema.safeParse(body);
  if (!parsed.success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid invite details" },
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
    const message = err instanceof Error ? err.message : "Failed to invite member";
    return guard.applyCookies(
      NextResponse.json({ error: message }, { status: 500 }),
    );
  }
}
