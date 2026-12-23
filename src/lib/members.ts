import { createSupabaseAdminClient } from "@/lib/supabase/server";

export interface EnrichedOrgMember {
  membership_id: string;
  user_id: string;
  email: string;
  display_name: string | null;
  role: string;
  can_call_time: boolean;
  invite_status: "active" | "invited";
  last_active_at: string | null;
  created_at: string;
}

export async function listEnrichedOrgMembers(
  orgId: string,
): Promise<{ members: EnrichedOrgMember[]; error: string | null }> {
  const admin = createSupabaseAdminClient();
  const [{ data: members, error }, { data: capRows, error: capErr }] =
    await Promise.all([
      admin.rpc("list_org_members", {
        p_org_id: orgId,
      }),
      admin.from("memberships").select("id, can_call_time").eq("org_id", orgId),
    ]);

  if (error || capErr) {
    return { members: [], error: "Unable to load team members." };
  }

  const capMap = new Map(
    (capRows ?? []).map((row) => [row.id, Boolean(row.can_call_time)]),
  );

  const authDetails = await Promise.all(
    (members ?? []).map(async (member) => {
      try {
        const { data } = await admin.auth.admin.getUserById(member.user_id);
        const user = data?.user;
        const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
        const rawName =
          typeof meta.full_name === "string"
            ? meta.full_name
            : typeof meta.name === "string"
              ? meta.name
              : null;
        const lastSignIn = user?.last_sign_in_at ?? null;
        return {
          user_id: member.user_id,
          display_name: rawName && rawName.trim() ? rawName.trim() : null,
          last_active_at: lastSignIn,
          invite_status: (lastSignIn ? "active" : "invited") as
            | "active"
            | "invited",
        };
      } catch {
        return {
          user_id: member.user_id,
          display_name: null,
          last_active_at: null,
          invite_status: "invited" as const,
        };
      }
    }),
  );

  const authMap = new Map(authDetails.map((d) => [d.user_id, d]));

  const enriched: EnrichedOrgMember[] = (members ?? []).map((member) => {
    const info = authMap.get(member.user_id);
    return {
      ...member,
      display_name: info?.display_name ?? null,
      can_call_time: capMap.get(member.membership_id) ?? false,
      invite_status: info?.invite_status ?? "invited",
      last_active_at: info?.last_active_at ?? null,
    };
  });

  return { members: enriched, error: null };
}
