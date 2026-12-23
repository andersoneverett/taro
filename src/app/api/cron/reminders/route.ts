import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/env";
import { runScheduledCronJob } from "@/lib/email/cron-runner";

function isValidCronAuthorization(
  headerValue: string | null,
  expectedSecret: string,
): boolean {
  if (!headerValue || !expectedSecret) {
    return false;
  }
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match || !match[1]) {
    return false;
  }
  const providedBuf = Buffer.from(match[1], "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

export const maxDuration = 60;

async function handleCronRequest(request: NextRequest): Promise<NextResponse> {
  const env = getServerEnv();
  if (
    !isValidCronAuthorization(
      request.headers.get("authorization"),
      env.CRON_SECRET,
    )
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await runScheduledCronJob();
  return NextResponse.json(result, { status: 200 });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  return handleCronRequest(request);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return handleCronRequest(request);
}
