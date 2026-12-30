import { randomUUID } from "node:crypto";
import { scheduleOutboxDrain } from "@/lib/email/schedule-outbox-drain";
import { getServerEnv } from "@/lib/env";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";

export interface PreallocatedManageToken {
  id: string;
  token_hash: string;
  key_version: number;
}

/**
 * Pre-generates versioned HMAC manage token rows in Node before calling RPCs
 * that may promote waiting volunteers into confirmed RSVPs.
 */
export function preallocateManageTokens(
  count: number,
): PreallocatedManageToken[] {
  const safeCount = Math.max(0, Math.min(50, Math.floor(count)));
  if (safeCount === 0) {
    return [];
  }
  const env = getServerEnv();
  const keyVersion = env.TOKEN_SECRET_CURRENT_VERSION;
  const tokens: PreallocatedManageToken[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const id = randomUUID();
    const derived = deriveVersionedToken({
      purpose: "manage",
      keyVersion,
      rowId: id,
      secrets: env.tokenSecrets,
    });
    tokens.push({
      id,
      token_hash: derived.tokenHash,
      key_version: derived.keyVersion,
    });
  }
  return tokens;
}

/**
 * Schedules best-effort post-response outbox drains for recently created
 * `waitlist_promoted` rows in an organization.
 */
export async function schedulePendingWaitlistPromotionDrains(
  orgId: string,
  shiftIds?: ReadonlyArray<string>,
): Promise<string[]> {
  const admin = createSupabaseAdminClient();
  const sinceIso = new Date(Date.now() - 60_000).toISOString();

  const { data } = await admin
    .from("email_outbox")
    .select("id, payload")
    .eq("org_id", orgId)
    .eq("kind", "waitlist_promoted")
    .eq("status", "pending")
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: true })
    .limit(50);

  if (!data || data.length === 0) {
    return [];
  }

  const filterSet =
    shiftIds && shiftIds.length > 0 ? new Set(shiftIds) : null;
  const outboxIds: string[] = [];

  for (const row of data) {
    if (filterSet) {
      const payload =
        row.payload &&
        typeof row.payload === "object" &&
        !Array.isArray(row.payload)
          ? (row.payload as Record<string, unknown>)
          : null;
      const rowShiftId =
        typeof payload?.shift_id === "string" ? payload.shift_id : null;
      if (!rowShiftId || !filterSet.has(rowShiftId)) {
        continue;
      }
    }
    outboxIds.push(row.id);
    await scheduleOutboxDrain(row.id);
  }

  return outboxIds;
}
