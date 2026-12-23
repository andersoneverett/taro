"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

interface QueryErrorStateProps {
  /** Short title naming what failed to load, e.g. "Couldn't load events". */
  title: string;
  /** Optional plain-language detail explaining what happened. */
  description?: string;
}

export function QueryErrorState({
  title,
  description = "We ran into a temporary problem reaching the database. Your data is safe—try refreshing in a moment.",
}: QueryErrorStateProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <section
      role="alert"
      className="rounded-2xl border border-red-200 bg-red-50/80 p-6 shadow-sm sm:p-8"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl space-y-1.5">
          <p className="text-xs font-bold tracking-wider text-red-800 uppercase">
            Unable to Load Data
          </p>
          <h2 className="text-lg font-bold text-red-950">{title}</h2>
          <p className="text-sm text-red-900">{description}</p>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={() => {
            startTransition(() => {
              router.refresh();
            });
          }}
          className="min-h-[44px] shrink-0 rounded-xl bg-red-800 px-5 text-sm font-semibold text-white shadow-sm hover:bg-red-900 disabled:opacity-60"
        >
          {isPending ? "Retrying..." : "Try Again"}
        </button>
      </div>
    </section>
  );
}
