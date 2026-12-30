import Link from "next/link";
import { TaroLogo } from "@/components/brand";
import { resolveAuthState } from "@/lib/auth/guards";
import { createSupabaseServerClient } from "@/lib/supabase/server";

interface DocsHeaderProps {
  showDocsLink?: boolean;
}

export async function DocsHeader({ showDocsLink = false }: DocsHeaderProps) {
  let isSignedIn = false;
  try {
    const supabase = await createSupabaseServerClient();
    const auth = await resolveAuthState(supabase);
    isSignedIn = Boolean(auth);
  } catch {
    isSignedIn = false;
  }

  return (
    <header className="border-b border-[var(--brand-border)] bg-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
        <Link href="/" aria-label="Taro home" className="rounded-full">
          <TaroLogo variant="horizontal" height={34} priority />
        </Link>
        <div className="flex items-center gap-3 text-sm font-semibold">
          {showDocsLink ? (
            <Link
              href="/docs"
              className="text-[var(--brand-primary)] hover:underline"
            >
              Docs
            </Link>
          ) : null}
          <Link
            href="/contact"
            className="text-[var(--brand-muted)] hover:text-[var(--brand-ink)]"
          >
            Contact
          </Link>
          {isSignedIn ? (
            <Link
              href="/app"
              className="inline-flex min-h-[38px] items-center rounded-full bg-[var(--brand-primary)] px-4 text-white hover:bg-[var(--brand-primary-hover)]"
            >
              Open workspace
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="inline-flex min-h-[38px] items-center rounded-full border border-[var(--brand-border-strong)] bg-white px-4 text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
              >
                Sign in
              </Link>
              <Link
                href="/get-started"
                className="inline-flex min-h-[38px] items-center rounded-full bg-[var(--brand-primary)] px-4 text-white hover:bg-[var(--brand-primary-hover)]"
              >
                Get started free
              </Link>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
