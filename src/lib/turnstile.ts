import { getServerEnv } from "@/lib/env";

const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const DEFAULT_TURNSTILE_TIMEOUT_MS = 5_000;

export interface TurnstileVerificationResult {
  success: boolean;
  errorCodes: string[];
}

export async function verifyTurnstileToken(params: {
  token: string;
  remoteIp?: string;
  timeoutMs?: number;
}): Promise<TurnstileVerificationResult> {
  const env = getServerEnv();
  const timeoutMs = params.timeoutMs ?? DEFAULT_TURNSTILE_TIMEOUT_MS;
  const form = new URLSearchParams({
    secret: env.TURNSTILE_SECRET_KEY,
    response: params.token,
  });
  if (params.remoteIp) {
    form.set("remoteip", params.remoteIp);
  }

  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return { success: false, errorCodes: [`http_${response.status}`] };
    }
    const payload = (await response.json()) as {
      success?: boolean;
      "error-codes"?: string[];
    };
    return {
      success: payload.success === true,
      errorCodes: payload["error-codes"] ?? [],
    };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      return { success: false, errorCodes: ["timeout"] };
    }
    return { success: false, errorCodes: ["network_error"] };
  }
}
