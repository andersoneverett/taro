import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PoweredByTaro } from "@/components/brand";
import { PublicJoinForm } from "@/components/public-join-form";
import { getServerEnv } from "@/lib/env";
import { loadPublicOrgPageData } from "@/lib/public-pages";
import { getContrastInk } from "@/lib/ui/format";

interface PublicJoinPageProps {
  params: Promise<{ orgSlug: string }>;
}

export async function generateMetadata({
  params,
}: PublicJoinPageProps): Promise<Metadata> {
  const { orgSlug } = await params;
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    return { title: "Not Found" };
  }
  return {
    title: `Join ${data.org.name}`,
    description: `Sign up to volunteer with ${data.org.name}.`,
  };
}

export default async function PublicJoinPage({ params }: PublicJoinPageProps) {
  const { orgSlug } = await params;
  const data = await loadPublicOrgPageData(orgSlug);
  if (!data) {
    notFound();
  }

  const { org } = data;
  const headerInk = getContrastInk(org.brand_color);
  const subInkClass =
    headerInk === "#FFFFFF" ? "text-white/85" : "text-[#1B1426]/80";
  const turnstileSiteKey = getServerEnv().NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header
        className="px-6 py-10"
        style={{ backgroundColor: org.brand_color, color: headerInk }}
      >
        <div className="mx-auto max-w-2xl">
          <Link
            href={`/${org.slug}`}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase hover:underline ${subInkClass}`}
          >
            ← {org.name} Events
          </Link>
          <h1 className="mt-3 text-3xl font-bold tracking-tight">
            Volunteer with {org.name}
          </h1>
          <p className={`mt-2 text-sm leading-relaxed ${subInkClass}`}>
            Sign up to stay in the loop and get notified when new shifts open up.
          </p>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-6 py-8">
        <PublicJoinForm
          orgSlug={org.slug}
          orgName={org.name}
          brandColor={org.brand_color}
          turnstileSiteKey={turnstileSiteKey}
        />
      </main>

      <footer className="border-t border-[var(--brand-border)] bg-white py-5">
        <div className="flex justify-center">
          <PoweredByTaro variant="horizontal" height={24} />
        </div>
      </footer>
    </div>
  );
}
