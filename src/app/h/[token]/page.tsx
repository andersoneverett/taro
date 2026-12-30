import type { Metadata } from "next";
import { PoweredByTaro } from "@/components/brand";
import { HostCheckInClient } from "@/components/host-checkin-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Volunteer Host Check-In",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

interface HostPageProps {
  params: Promise<{ token: string }>;
}

export default async function HostCheckInPage({ params }: HostPageProps) {
  const { token } = await params;

  return (
    <div className="flex min-h-screen flex-col bg-[var(--brand-canvas)]">
      <main className="flex-1">
        <HostCheckInClient token={token} />
      </main>
      <footer className="border-t border-[var(--brand-border)] bg-white py-4 print:hidden">
        <div className="flex justify-center">
          <PoweredByTaro variant="horizontal" height={22} />
        </div>
      </footer>
    </div>
  );
}
