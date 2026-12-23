"use client";

import { useState, type ReactNode } from "react";

interface FieldLogTabsProps {
  initialTab: "log" | "debriefs";
  entryCount: number;
  debriefCount: number;
  fieldLogContent: ReactNode;
  debriefsContent: ReactNode;
}

export function FieldLogTabs({
  initialTab,
  entryCount,
  debriefCount,
  fieldLogContent,
  debriefsContent,
}: FieldLogTabsProps) {
  const [activeTab, setActiveTab] = useState<"log" | "debriefs">(initialTab);

  return (
    <div className="space-y-6">
      <div
        className="inline-flex rounded-xl border border-[var(--brand-border)] bg-white p-1 shadow-sm"
        role="tablist"
        aria-label="Field log sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "log"}
          onClick={() => setActiveTab("log")}
          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === "log"
              ? "bg-[var(--brand-primary)] text-white"
              : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Field Log ({entryCount.toLocaleString()})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "debriefs"}
          onClick={() => setActiveTab("debriefs")}
          className={`min-h-[44px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === "debriefs"
              ? "bg-[var(--brand-primary)] text-white"
              : "text-[var(--brand-ink)] hover:bg-[var(--brand-surface)]"
          }`}
        >
          Shift Debriefs ({debriefCount.toLocaleString()})
        </button>
      </div>

      {activeTab === "log" ? fieldLogContent : debriefsContent}
    </div>
  );
}
