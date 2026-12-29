/**
 * Shared atomic first-writer-wins Resend payload freeze helper across all 4 queue tables.
 * Governing spec: docs/batch-d-email-templates-and-followups-spec.md (v1.2) Section 6.1.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@/lib/supabase/database.types";
import type { ResendEmailInput } from "@/lib/email/resend";

export const IDEMPOTENCY_WINDOW_CUTOFF_MS = 23 * 3600 * 1000; // 23h (inside Resend's 24h window)

export type QueueTableName =
  | "email_outbox"
  | "reminder_sends"
  | "followup_sends"
  | "weekly_digest_sends"
  | "broadcast_sends";

export type FreezePayloadResult =
  | {
      status: "ready";
      payload: ResendEmailInput;
      frozenAt: string;
      wasAlreadyFrozen: boolean;
    }
  | { status: "expired" }
  | { status: "error"; error: string };

export function isFrozenPayloadExpired(
  payloadFrozenAt: string,
  nowMs: number = Date.now(),
): boolean {
  const frozenMs = Date.parse(payloadFrozenAt);
  if (!Number.isFinite(frozenMs)) {
    return true;
  }
  return nowMs - frozenMs > IDEMPOTENCY_WINDOW_CUTOFF_MS;
}

export function computeBoundedRetryDelayMs(
  retryAfterSeconds: number | undefined,
  maxDelayMs = 5_000,
): number {
  if (
    retryAfterSeconds === undefined ||
    !Number.isFinite(retryAfterSeconds) ||
    retryAfterSeconds <= 0
  ) {
    return 0;
  }
  return Math.min(Math.round(retryAfterSeconds * 1000), Math.max(0, maxDelayMs));
}

function isValidFrozenPayload(value: unknown): value is ResendEmailInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.from === "string" &&
    typeof obj.to === "string" &&
    typeof obj.subject === "string" &&
    typeof obj.html === "string" &&
    typeof obj.text === "string"
  );
}

/**
 * Atomically freezes a complete ResendEmailInput on the queue row using
 * first-writer-wins semantics (`WHERE id = $1 AND payload_frozen_at IS NULL`).
 * If another concurrent worker won the race, re-reads and returns the winning
 * worker's payload verbatim.
 */
export async function freezeOrLoadQueuePayload(params: {
  admin: SupabaseClient<Database>;
  table: QueueTableName;
  id: string;
  existingPayload: unknown;
  existingFrozenAt: string | null;
  extraColumnsOnFreeze?: Record<string, unknown>;
  buildPayload: () => ResendEmailInput;
  nowMs?: number;
}): Promise<FreezePayloadResult> {
  const nowMs = params.nowMs ?? Date.now();

  if (params.existingFrozenAt !== null) {
    if (isFrozenPayloadExpired(params.existingFrozenAt, nowMs)) {
      return { status: "expired" };
    }
    if (isValidFrozenPayload(params.existingPayload)) {
      return {
        status: "ready",
        payload: params.existingPayload,
        frozenAt: params.existingFrozenAt,
        wasAlreadyFrozen: true,
      };
    }
    return { status: "error", error: "frozen_payload_corrupt" };
  }

  const candidate = params.buildPayload();
  const frozenAtIso = new Date(nowMs).toISOString();

  const updateBody: Record<string, unknown> = {
    rendered_payload: candidate as unknown as Json,
    payload_frozen_at: frozenAtIso,
    ...(params.extraColumnsOnFreeze ?? {}),
  };

  // All 4 queue tables share (id, rendered_payload, payload_frozen_at).
  const { data: updated, error: updateErr } = await params.admin
    .from(params.table)
    .update(updateBody as never)
    .eq("id", params.id)
    .is("payload_frozen_at", null)
    .select("rendered_payload, payload_frozen_at")
    .maybeSingle();

  if (updateErr) {
    return { status: "error", error: updateErr.message };
  }

  if (updated && updated.payload_frozen_at) {
    if (!isValidFrozenPayload(updated.rendered_payload)) {
      return { status: "error", error: "frozen_payload_corrupt" };
    }
    return {
      status: "ready",
      payload: updated.rendered_payload,
      frozenAt: updated.payload_frozen_at,
      wasAlreadyFrozen: false,
    };
  }

  // Lost concurrent-worker race: reload the winning worker's frozen payload.
  const { data: winner, error: reloadErr } = await params.admin
    .from(params.table)
    .select("rendered_payload, payload_frozen_at")
    .eq("id", params.id)
    .maybeSingle();

  if (reloadErr) {
    return { status: "error", error: reloadErr.message };
  }
  if (!winner || !winner.payload_frozen_at) {
    return { status: "error", error: "missing_frozen_payload_after_race" };
  }
  if (isFrozenPayloadExpired(winner.payload_frozen_at, nowMs)) {
    return { status: "expired" };
  }
  if (!isValidFrozenPayload(winner.rendered_payload)) {
    return { status: "error", error: "frozen_payload_corrupt" };
  }

  return {
    status: "ready",
    payload: winner.rendered_payload,
    frozenAt: winner.payload_frozen_at,
    wasAlreadyFrozen: true,
  };
}
