import { notFound, redirect } from "next/navigation";
import { OrgPeopleManager } from "@/components/org-people-manager";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

interface OrgPeoplePageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function OrgPeoplePage({ params }: OrgPeoplePageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/people`)}`);
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  if (!membership || membership.role !== "admin") {
    redirect(`/app/${org.slug}`);
  }
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/people`));
  }

  const [{ data: people }, { data: rsvps }] = await Promise.all([
    admin
      .from("people")
      .select(
        "id, first_name, last_name, email, phone, reminders_opt_out, created_at",
      )
      .eq("org_id", org.id)
      .order("last_name", { ascending: true })
      .order("first_name", { ascending: true }),
    admin.from("rsvps").select("person_id, status").eq("org_id", org.id),
  ]);

  const counts = new Map<string, { total: number; attended: number }>();
  for (const row of rsvps ?? []) {
    const current = counts.get(row.person_id) ?? { total: 0, attended: 0 };
    if (row.status !== "cancelled") {
      current.total += 1;
    }
    if (row.status === "attended") {
      current.attended += 1;
    }
    counts.set(row.person_id, current);
  }

  const initialPeople = (people ?? []).map((person) => {
    const stat = counts.get(person.id) ?? { total: 0, attended: 0 };
    return {
      ...person,
      active_rsvp_count: stat.total,
      attended_count: stat.attended,
    };
  });

  return (
    <OrgPeopleManager
      orgSlug={org.slug}
      isSuspended={org.status !== "active"}
      initialPeople={initialPeople}
    />
  );
}
