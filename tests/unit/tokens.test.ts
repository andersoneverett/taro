import { describe, expect, it } from "vitest";
import {
  deriveRawToken,
  deriveVersionedToken,
  hashRawToken,
  isKeyVersionAllowed,
} from "@/lib/tokens";

const secrets = {
  "1": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "2": "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
};

describe("versioned HMAC tokens", () => {
  it("derives deterministic base64url HMAC tokens and 64-hex SHA-256 hashes", () => {
    const rowId = "11111111-1111-4111-8111-111111111111";
    const first = deriveVersionedToken({
      purpose: "manage",
      keyVersion: 1,
      rowId,
      secrets,
    });
    const second = deriveVersionedToken({
      purpose: "manage",
      keyVersion: 1,
      rowId,
      secrets,
    });

    expect(first).toEqual(second);
    expect(first.rawToken).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(first.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRawToken(first.rawToken)).toBe(first.tokenHash);
    expect(first.keyVersion).toBe(1);
  });

  it("isolates tokens by purpose, key version, and rowId", () => {
    const rowA = "11111111-1111-4111-8111-111111111111";
    const rowB = "22222222-2222-4222-8222-222222222222";

    const manageV1A = deriveRawToken({ purpose: "manage", keyVersion: 1, rowId: rowA, secrets });
    const unsubV1A = deriveRawToken({ purpose: "unsubscribe", keyVersion: 1, rowId: rowA, secrets });
    const manageV2A = deriveRawToken({ purpose: "manage", keyVersion: 2, rowId: rowA, secrets });
    const manageV1B = deriveRawToken({ purpose: "manage", keyVersion: 1, rowId: rowB, secrets });

    expect(new Set([manageV1A, unsubV1A, manageV2A, manageV1B]).size).toBe(4);
  });

  it("enforces key rotation and revocation via minVersion", () => {
    expect(isKeyVersionAllowed(1, 1)).toBe(true);
    expect(isKeyVersionAllowed(1, 2)).toBe(false);
    expect(isKeyVersionAllowed(2, 2)).toBe(true);
    expect(isKeyVersionAllowed(3, 2)).toBe(true);
  });

  it("throws when secret version is missing or malformed", () => {
    const rowId = "11111111-1111-4111-8111-111111111111";
    expect(() =>
      deriveRawToken({ purpose: "manage", keyVersion: 99, rowId, secrets }),
    ).toThrow(/key version 99/);

    expect(() =>
      deriveRawToken({
        purpose: "manage",
        keyVersion: 1,
        rowId: "bad|id",
        secrets,
      }),
    ).toThrow(/rowId/);
  });
});
