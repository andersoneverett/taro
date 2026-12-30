import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TaroLogo } from "@/components/brand";
import { DOC_ENTRIES, loadDocBySlug } from "@/lib/docs";

interface DocArticlePageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return DOC_ENTRIES.map((entry) => ({ slug: entry.slug }));
}

export async function generateMetadata({
  params,
}: DocArticlePageProps): Promise<Metadata> {
  const { slug } = await params;
  const doc = await loadDocBySlug(slug);
  if (!doc) {
    return { title: "Guide Not Found" };
  }
  return {
    title: `${doc.meta.title} — Docs`,
    description: doc.meta.summary,
  };
}

export default async function DocArticlePage({ params }: DocArticlePageProps) {
  const { slug } = await params;
  const doc = await loadDocBySlug(slug);
  if (!doc) {
    notFound();
  }

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <header className="border-b border-[var(--brand-border)] bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
          <Link href="/" aria-label="Taro home" className="rounded-full">
            <TaroLogo variant="horizontal" height={34} priority />
          </Link>
          <div className="flex items-center gap-3 text-sm font-semibold">
            <Link
              href="/docs"
              className="text-[var(--brand-primary)] hover:underline"
            >
              Docs
            </Link>
            <Link
              href="/contact"
              className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
            >
              Contact
            </Link>
            <Link
              href="/get-started"
              className="inline-flex min-h-[38px] items-center rounded-full bg-[var(--brand-primary)] px-4 text-white hover:bg-[var(--brand-primary-hover)]"
            >
              Get started free
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-1 gap-8 px-6 py-10 lg:grid-cols-12">
        <aside className="lg:col-span-3">
          <nav
            aria-label="Documentation guides"
            className="rounded-2xl border border-[var(--brand-border)] bg-white p-4 shadow-sm lg:sticky lg:top-6"
          >
            <Link
              href="/docs"
              className="block px-3 pb-2 text-xs font-bold tracking-wider text-[var(--brand-muted)] uppercase hover:text-[var(--brand-ink)]"
            >
              All Guides
            </Link>
            <ul className="space-y-1">
              {DOC_ENTRIES.map((entry) => {
                const active = entry.slug === doc.meta.slug;
                return (
                  <li key={entry.slug}>
                    <Link
                      href={`/docs/${entry.slug}`}
                      aria-current={active ? "page" : undefined}
                      className={`block rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                        active
                          ? "bg-[var(--brand-surface)] font-bold text-[var(--brand-primary-hover)]"
                          : "text-[var(--brand-ink)] hover:bg-[var(--brand-canvas)]"
                      }`}
                    >
                      {entry.title}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        </aside>

        <div className="space-y-6 lg:col-span-9">
          <article className="rounded-2xl border border-[var(--brand-border)] bg-white p-7 shadow-sm sm:p-10">
            <div
              className="prose-event max-w-none"
              dangerouslySetInnerHTML={{ __html: doc.html }}
            />
          </article>

          <nav
            aria-label="Guide pagination"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            {doc.prev ? (
              <Link
                href={`/docs/${doc.prev.slug}`}
                className="inline-flex min-h-[42px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                ← {doc.prev.title}
              </Link>
            ) : (
              <span />
            )}
            {doc.next ? (
              <Link
                href={`/docs/${doc.next.slug}`}
                className="inline-flex min-h-[42px] items-center rounded-full bg-[var(--brand-primary)] px-5 text-sm font-semibold text-white hover:bg-[var(--brand-primary-hover)]"
              >
                {doc.next.title} →
              </Link>
            ) : (
              <Link
                href="/contact"
                className="inline-flex min-h-[42px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-5 text-sm font-semibold text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Still need help? Contact us →
              </Link>
            )}
          </nav>
        </div>
      </main>
    </div>
  );
}
