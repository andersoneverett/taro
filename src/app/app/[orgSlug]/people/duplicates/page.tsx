import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  PeopleDuplicatesConsole,
  type DuplicatePair,
} from "@/components/people-duplicates-console";
import { mfaRedirectPath, resolveAuthState } from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Duplicate Supporters",
};

interface PeopleDuplicatesPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function PeopleDuplicatesPage({
  params,
}: PeopleDuplicatesPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(
      `/login?next=${encodeURIComponent(`/app/${orgSlug}/people/duplicates`)}`,
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: org } = await admin
    .from("orgs")
    .select("id, slug, name, status")
    .eq("slug", orgSlug.toLowerCase())
    .maybeSingle();

  if (!org) {
    notFound();
  }

  const membership = auth.memberships.find((m) => m.org.id === org.id);
  const hasSupporterLink = auth.personAccounts.some((pa) => pa.org.id === org.id);

  // Strictly admin (aal2) only (not organizer, not read-only Platform Admin)
  if (!membership) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : `/app/${org.slug}/people`);
  }
  if (membership.role !== "admin") {
    redirect(`/app/${org.slug}/people`);
  }
  if (auth.aal !== "aal2") {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/people/duplicates`));
  }

  const { data: dupPayload } = await admin.rpc("find_duplicate_people", {
    p_org_id: org.id,
    p_actor_user_id: auth.userId,
    p_actor_aal: auth.aal,
    p_limit: 50,
  });

  const pairs: DuplicatePair[] =
    dupPayload &&
    typeof dupPayload === "object" &&
    !Array.isArray(dupPayload) &&
    Array.isArray((dupPayload as { pairs?: unknown[] }).pairs)
      ? ((dupPayload as unknown as { pairs: DuplicatePair[] }).pairs ?? [])
      : [];

  return (
    <div className="space-y-4">
      <nav
        aria-label="People sections"
        className="flex flex-wrap items-center gap-2 border-b border-[var(--brand-border)] pb-3"
      >
        <Link
          href={`/app/${org.slug}/people`}
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Directory
        </Link>
        <Link
          href={`/app/${org.slug}/people/import`}
          className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
        >
          Import People
        </Link>
        <Link
          href={`/app/${org.slug}/people/duplicates`}
          aria-current="page"
          className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm"
        >
          Duplicates
        </Link>
      </nav>

      <PeopleDuplicatesConsole
        orgSlug={org.slug}
        canMerge={org.status === "active"}
        isSuspended={org.status !== "active"}
        initialPairs={pairs}
      />
    </div>
  );
}
