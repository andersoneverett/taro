import { createHash, createHmac } from "node:crypto";

export type TokenPurpose = "manage" | "unsubscribe";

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
