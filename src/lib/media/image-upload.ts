import { randomUUID } from "node:crypto";
import sharp, { type Metadata } from "sharp";
import { enforceRateLimit, FIFTEEN_MINUTES_SECONDS } from "@/lib/rate-limit";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const MEDIA_BUCKET = "taro-public-media";
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_IMAGE_PIXELS = 16_000_000; // 16 MP bomb protection
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_ORG_MEDIA_OBJECTS = 50;
export const MEDIA_UPLOAD_RATE_LIMIT = 20;

export class MediaUploadError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "MediaUploadError";
    this.status = status;
    this.code = code;
  }
}

function hasSvgSignature(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return (
    head.startsWith("<svg") ||
    head.includes("<svg") ||
    head.startsWith("<?xml")
  );
}

function detectAllowedMagicFormat(
  buffer: Buffer,
): "jpeg" | "png" | "webp" | null {
  if (buffer.length < 12) return null;
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }
  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

/**
 * Validates magic bytes, rejects SVG / polyglots / decompression bombs,
 * decodes with strict pixel-dimension limits, strips ALL EXIF/GPS/ICC metadata,
 * and re-encodes server-side to clean WebP.
 */
export async function validateAndReencodeImage(
  rawBuffer: Buffer,
): Promise<{ buffer: Buffer; contentType: "image/webp"; extension: "webp" }> {
  if (rawBuffer.length === 0) {
    throw new MediaUploadError("Please choose an image file.", 400, "empty_file");
  }
  if (rawBuffer.length > MAX_IMAGE_BYTES) {
    throw new MediaUploadError(
      "Image must be 5 MB or smaller.",
      413,
      "file_too_large",
    );
  }
  if (hasSvgSignature(rawBuffer)) {
    throw new MediaUploadError(
      "SVG images are not allowed. Please upload a JPEG, PNG, or WebP image.",
      400,
      "unsupported_image_type",
    );
  }
  const magic = detectAllowedMagicFormat(rawBuffer);
  if (!magic) {
    throw new MediaUploadError(
      "Please upload a valid JPEG, PNG, or WebP image.",
      400,
      "unsupported_image_type",
    );
  }

  let metadata: Metadata;
  try {
    const decoder = sharp(rawBuffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: "error",
    });
    metadata = await decoder.metadata();
  } catch {
    throw new MediaUploadError(
      "That image could not be read or exceeds allowed dimensions.",
      400,
      "invalid_image",
    );
  }

  if (
    !metadata.width ||
    !metadata.height ||
    metadata.width > MAX_IMAGE_DIMENSION ||
    metadata.height > MAX_IMAGE_DIMENSION ||
    metadata.width * metadata.height > MAX_IMAGE_PIXELS
  ) {
    throw new MediaUploadError(
      "Image dimensions must be 4096×4096 pixels or smaller.",
      400,
      "image_dimensions_exceeded",
    );
  }

  if (
    metadata.format !== "jpeg" &&
    metadata.format !== "png" &&
    metadata.format !== "webp"
  ) {
    throw new MediaUploadError(
      "Only JPEG, PNG, and WebP images are supported.",
      400,
      "unsupported_image_type",
    );
  }

  try {
    // Re-encode WITHOUT calling .withMetadata() so ALL EXIF, GPS, IPTC, and ICC metadata are stripped.
    const cleanBuffer = await sharp(rawBuffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: "error",
    })
      .rotate()
      .resize({
        width: 2048,
        height: 2048,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 84 })
      .toBuffer();

    return {
      buffer: cleanBuffer,
      contentType: "image/webp",
      extension: "webp",
    };
  } catch {
    throw new MediaUploadError(
      "Could not process that image. Please try another file.",
      400,
      "invalid_image",
    );
  }
}

export async function enqueueStorageCleanup(storageKey: string): Promise<void> {
  if (!storageKey) return;
  const admin = createSupabaseAdminClient();
  await admin
    .from("storage_cleanup_queue")
    .upsert(
      { bucket: MEDIA_BUCKET, storage_key: storageKey },
      { onConflict: "storage_key", ignoreDuplicates: true },
    );
}

/**
 * Enforces per-org upload rate limit & object count quota, validates/re-encodes
 * image bytes, and uploads to a server-generated create-only `{org_id}/{uuid}.webp` key.
 */
export async function uploadOrgMediaImage(params: {
  orgId: string;
  rawBuffer: Buffer;
}): Promise<{ storageKey: string; publicUrl: string }> {
  const allowedRate = await enforceRateLimit({
    key: `media_upload_org:${params.orgId}`,
    limit: MEDIA_UPLOAD_RATE_LIMIT,
    windowSeconds: FIFTEEN_MINUTES_SECONDS,
  });
  if (!allowedRate) {
    throw new MediaUploadError(
      "Too many image uploads. Please wait a few minutes and try again.",
      429,
      "rate_limited",
    );
  }

  const reencoded = await validateAndReencodeImage(params.rawBuffer);
  const admin = createSupabaseAdminClient();

  // Check per-org object quota (existing files under org prefix).
  const { data: existingObjects } = await admin.storage
    .from(MEDIA_BUCKET)
    .list(params.orgId, { limit: MAX_ORG_MEDIA_OBJECTS + 1 });
  if ((existingObjects?.length ?? 0) >= MAX_ORG_MEDIA_OBJECTS) {
    throw new MediaUploadError(
      "This workspace has reached its image storage limit. Remove unused images first.",
      429,
      "storage_quota_exceeded",
    );
  }

  // Server-generated create-only object path — never trust client filenames or paths.
  const storageKey = `${params.orgId}/${randomUUID()}.${reencoded.extension}`;
  const { error: uploadError } = await admin.storage
    .from(MEDIA_BUCKET)
    .upload(storageKey, reencoded.buffer, {
      contentType: reencoded.contentType,
      cacheControl: "31536000",
      upsert: false,
    });

  if (uploadError) {
    throw new MediaUploadError(
      "Could not save the uploaded image right now. Please try again.",
      502,
      "upload_failed",
    );
  }

  const { data: pub } = admin.storage
    .from(MEDIA_BUCKET)
    .getPublicUrl(storageKey);

  return {
    storageKey,
    publicUrl: pub.publicUrl,
  };
}
