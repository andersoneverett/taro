import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  enqueueStorageCleanup,
  MediaUploadError,
  uploadOrgMediaImage,
} from "@/lib/media/image-upload";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

interface RouteContext {
  params: Promise<{ orgSlug: string; eventId: string }>;
}

const uuidSchema = z.string().uuid();
const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(eventId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid event ID.", code: "validation_error" },
        { status: 400, headers: HEADERS },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: eventRow } = await admin
    .from("events")
    .select("id, hero_storage_key")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!eventRow) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Event not found.", code: "not_found" },
        { status: 404, headers: HEADERS },
      ),
    );
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const entry = form.get("file");
    if (entry instanceof File) {
      file = entry;
    }
  } catch {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please upload an image using multipart form data.", code: "validation_error" },
        { status: 400, headers: HEADERS },
      ),
    );
  }

  if (!file) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please choose an image file to upload.", code: "validation_error" },
        { status: 400, headers: HEADERS },
      ),
    );
  }

  let uploaded: { storageKey: string; publicUrl: string };
  try {
    const rawBuffer = Buffer.from(await file.arrayBuffer());
    uploaded = await uploadOrgMediaImage({
      orgId: guard.org.id,
      rawBuffer,
    });
  } catch (err) {
    if (err instanceof MediaUploadError) {
      return guard.applyCookies(
        NextResponse.json(
          { error: err.message, code: err.code },
          { status: err.status, headers: HEADERS },
        ),
      );
    }
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not upload event image right now.", code: "server_error" },
        { status: 500, headers: HEADERS },
      ),
    );
  }

  // Tightening #4: Only persist server-generated key/URL; enqueue orphan if DB update fails.
  const { error: dbErr } = await admin
    .from("events")
    .update({
      hero_image_url: uploaded.publicUrl,
      hero_storage_key: uploaded.storageKey,
    })
    .eq("id", eventId)
    .eq("org_id", guard.org.id);

  if (dbErr) {
    await enqueueStorageCleanup(uploaded.storageKey);
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not save event image. Please try again.", code: "server_error" },
        { status: 500, headers: HEADERS },
      ),
    );
  }

  if (eventRow.hero_storage_key) {
    await enqueueStorageCleanup(eventRow.hero_storage_key);
  }

  return guard.applyCookies(
    NextResponse.json(
      { hero_image_url: uploaded.publicUrl },
      { status: 200, headers: HEADERS },
    ),
  );
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug, eventId } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return guard.response;
  }

  if (!uuidSchema.safeParse(eventId).success) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Please provide a valid event ID.", code: "validation_error" },
        { status: 400, headers: HEADERS },
      ),
    );
  }

  const admin = createSupabaseAdminClient();
  const { data: eventRow } = await admin
    .from("events")
    .select("id, hero_storage_key")
    .eq("id", eventId)
    .eq("org_id", guard.org.id)
    .maybeSingle();

  if (!eventRow) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Event not found.", code: "not_found" },
        { status: 404, headers: HEADERS },
      ),
    );
  }

  const { error: dbErr } = await admin
    .from("events")
    .update({ hero_image_url: null, hero_storage_key: null })
    .eq("id", eventId)
    .eq("org_id", guard.org.id);

  if (dbErr) {
    return guard.applyCookies(
      NextResponse.json(
        { error: "Could not remove event image right now.", code: "server_error" },
        { status: 500, headers: HEADERS },
      ),
    );
  }

  if (eventRow.hero_storage_key) {
    await enqueueStorageCleanup(eventRow.hero_storage_key);
  }

  return guard.applyCookies(
    NextResponse.json({ ok: true }, { status: 200, headers: HEADERS }),
  );
}
