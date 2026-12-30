import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export type TokenPurpose =
  | "manage"
  | "unsubscribe"
  | "digest_unsubscribe"
  | "host_checkin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DeriveTokenParams {
  purpose: TokenPurpose;
  keyVersion: number;
  rowId: string;
  secrets: Readonly<Record<string, string>>;
}

export interface DerivedVersionedToken {
  rawToken: string;
  tokenHash: string;
  keyVersion: number;
}

const hex64Regex = /^[0-9a-fA-F]{64}$/;

/**
 * Derives a deterministic, versioned HMAC-SHA256 token using Node crypto.
 * Format: base64url(HMAC-SHA256(secret[keyVersion], "{purpose}|{keyVersion}|{rowId}"))
 */
export function deriveRawToken(params: DeriveTokenParams): string {
  const { purpose, keyVersion, rowId, secrets } = params;
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new Error("Token keyVersion must be a positive integer");
  }
  if (!rowId || rowId.includes("|")) {
    throw new Error("Token rowId must be a non-empty identifier without '|'");
  }

  const secretHex = secrets[String(keyVersion)];
  if (!secretHex || !hex64Regex.test(secretHex)) {
    throw new Error(
      `Missing or invalid 64-hex signing secret for key version ${keyVersion}`,
    );
  }

  const payload = `${purpose}|${keyVersion}|${rowId}`;
  return createHmac("sha256", Buffer.from(secretHex, "hex"))
    .update(payload, "utf8")
    .digest("base64url");
}

/**
 * Computes the hex-encoded SHA-256 hash stored in Postgres.
 */
export function hashRawToken(rawToken: string): string {
  if (!rawToken) {
    throw new Error("rawToken must be non-empty");
  }
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function deriveVersionedToken(
  params: DeriveTokenParams,
): DerivedVersionedToken {
  const rawToken = deriveRawToken(params);
  const tokenHash = hashRawToken(rawToken);
  return {
    rawToken,
    tokenHash,
    keyVersion: params.keyVersion,
  };
}

export function isKeyVersionAllowed(
  keyVersion: number,
  minVersion: number,
): boolean {
  return (
    Number.isInteger(keyVersion) &&
    Number.isInteger(minVersion) &&
    keyVersion >= minVersion
  );
}

/**
 * Builds a signed digest unsubscribe token: `${orgId}.${keyVersion}.${mac}`.
 * No DB hash column is needed because `orgId` is embedded and authenticated by HMAC.
 */
export function buildDigestUnsubscribeToken(params: {
  orgId: string;
  keyVersion: number;
  secrets: Readonly<Record<string, string>>;
}): string {
  if (!UUID_REGEX.test(params.orgId)) {
    throw new Error("Digest unsubscribe orgId must be a valid UUID");
  }
  const mac = deriveRawToken({
    purpose: "digest_unsubscribe",
    keyVersion: params.keyVersion,
    rowId: params.orgId,
    secrets: params.secrets,
  });
  return `${params.orgId}.${params.keyVersion}.${mac}`;
}

export type VerifyDigestUnsubscribeTokenResult =
  | { ok: true; orgId: string; keyVersion: number }
  | {
      ok: false;
      reason:
        | "malformed"
        | "revoked_version"
        | "missing_secret"
        | "invalid_signature";
    };

/**
 * Constant-time verifier for `${orgId}.${keyVersion}.${mac}` digest unsubscribe tokens.
 * Checks equal buffer lengths before calling timingSafeEqual to avoid RangeError on
 * truncated or malformed MACs.
 */
export function verifyDigestUnsubscribeToken(params: {
  token: string;
  secrets: Readonly<Record<string, string>>;
  minKeyVersion: number;
}): VerifyDigestUnsubscribeTokenResult {
  const trimmed = params.token.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "malformed" };
  }
  const [orgId, verStr, providedMac] = parts;
  if (
    !orgId ||
    !verStr ||
    !providedMac ||
    !UUID_REGEX.test(orgId) ||
    !/^\d+$/.test(verStr)
  ) {
    return { ok: false, reason: "malformed" };
  }

  const keyVersion = Number.parseInt(verStr, 10);
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    return { ok: false, reason: "malformed" };
  }
  if (!isKeyVersionAllowed(keyVersion, params.minKeyVersion)) {
    return { ok: false, reason: "revoked_version" };
  }

  const secretHex = params.secrets[String(keyVersion)];
  if (!secretHex || !hex64Regex.test(secretHex)) {
    return { ok: false, reason: "missing_secret" };
  }

  const expectedMac = deriveRawToken({
    purpose: "digest_unsubscribe",
    keyVersion,
    rowId: orgId,
    secrets: params.secrets,
  });

  const providedBuf = Buffer.from(providedMac, "utf8");
  const expectedBuf = Buffer.from(expectedMac, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return { ok: false, reason: "invalid_signature" };
  }
  if (!timingSafeEqual(providedBuf, expectedBuf)) {
    return { ok: false, reason: "invalid_signature" };
  }

  return { ok: true, orgId, keyVersion };
}
