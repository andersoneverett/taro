import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  PeopleImportWizard,
  type ImportHistoryRow,
} from "@/components/people-import-wizard";
import {
  canAccessOrgFinancials,
  mfaRedirectPath,
  resolveAuthState,
} from "@/lib/auth/guards";
import {
  createSupabaseAdminClient,
  createSupabaseServerClient,
} from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Import People",
};

interface PeopleImportPageProps {
  params: Promise<{ orgSlug: string }>;
}

export default async function PeopleImportPage({
  params,
}: PeopleImportPageProps) {
  const { orgSlug } = await params;
  const supabase = await createSupabaseServerClient();
  const auth = await resolveAuthState(supabase);
  if (!auth) {
    redirect(`/login?next=${encodeURIComponent(`/app/${orgSlug}/people/import`)}`);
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
  if (!membership && !auth.isPlatformAdmin) {
    redirect(hasSupporterLink ? `/app/${org.slug}/me` : "/app");
  }
  if (
    ((membership && membership.role === "admin") ||
      (!membership && auth.isPlatformAdmin)) &&
    auth.aal !== "aal2"
  ) {
    redirect(mfaRedirectPath(auth, `/app/${org.slug}/people/import`));
  }

  const effectiveRole: "admin" | "organizer" | "platform_admin" = membership
    ? membership.role
    : "platform_admin";
  const isAdmin = effectiveRole === "admin" && auth.aal === "aal2";
  const canFinancial = canAccessOrgFinancials(auth, org.id);
  const canWrite =
    (effectiveRole === "admin" || effectiveRole === "organizer") &&
    org.status === "active";

  const [tagsRes, importsRes] = await Promise.all([
    admin
      .from("supporter_tags")
      .select("id, name, color")
      .eq("org_id", org.id)
      .order("name", { ascending: true }),
    admin
      .from("people_imports")
      .select(
        "id, filename, conflict_mode, default_source_code, total_rows, created_count, merged_count, skipped_count, error_count, row_errors, created_at",
      )
      .eq("org_id", org.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(25),
  ]);

  const initialImports: ImportHistoryRow[] = (importsRes.data ?? []).map((r) => ({
    id: r.id,
    filename: r.filename,
    conflict_mode: r.conflict_mode,
    default_source_code: r.default_source_code,
    total_rows: r.total_rows,
    created_count: r.created_count,
    merged_count: r.merged_count,
    skipped_count: r.skipped_count,
    error_count: r.error_count,
    row_errors: Array.isArray(r.row_errors)
      ? (r.row_errors as Array<{ row: number; field: string; code: string }>)
      : [],
    created_at: r.created_at,
  }));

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
          aria-current="page"
          className="inline-flex min-h-[38px] items-center rounded-lg bg-[var(--brand-primary)] px-4 text-sm font-semibold text-white shadow-sm"
        >
          Import People
        </Link>
        {effectiveRole === "admin" ? (
          <Link
            href={`/app/${org.slug}/people/duplicates`}
            className="inline-flex min-h-[38px] items-center rounded-lg border border-[var(--brand-border)] bg-white px-4 text-sm font-medium text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          >
            Duplicates
          </Link>
        ) : null}
      </nav>

      <PeopleImportWizard
        orgSlug={org.slug}
        isAdmin={isAdmin}
        canAccessFinancials={canFinancial}
        canWrite={canWrite}
        isSuspended={org.status !== "active"}
        isReadOnlyPlatformAdmin={effectiveRole === "platform_admin"}
        tags={tagsRes.data ?? []}
        initialImports={initialImports}
      />
    </div>
  );
}
