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
  expectedAction?: string;
  expectedHostname?: string;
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
      hostname?: string;
      action?: string;
      "error-codes"?: string[];
    };
    if (payload.success !== true) {
      return {
        success: false,
        errorCodes: payload["error-codes"] ?? [],
      };
    }

    const isProd = process.env.NODE_ENV === "production";
    if (params.expectedHostname) {
      const actualHost = payload.hostname?.trim().toLowerCase();
      const expectedHost = params.expectedHostname.trim().toLowerCase();
      if (isProd ? actualHost !== expectedHost : Boolean(actualHost && actualHost !== expectedHost)) {
        return { success: false, errorCodes: ["hostname_mismatch"] };
      }
    }
    if (params.expectedAction) {
      const actualAction = payload.action?.trim();
      const expectedAction = params.expectedAction.trim();
      if (isProd ? actualAction !== expectedAction : Boolean(actualAction && actualAction !== expectedAction)) {
        return { success: false, errorCodes: ["action_mismatch"] };
      }
    }

    return {
      success: true,
      errorCodes: payload["error-codes"] ?? [],
    };
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      return { success: false, errorCodes: ["timeout"] };
    }
    return { success: false, errorCodes: ["network_error"] };
  }
}
