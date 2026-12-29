import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as duplicatesGet } from "@/app/api/orgs/[orgSlug]/people/duplicates/route";
import { POST as importPreviewPost } from "@/app/api/orgs/[orgSlug]/people/import/preview/route";
import { POST as importPost } from "@/app/api/orgs/[orgSlug]/people/import/route";
import { GET as importsGet } from "@/app/api/orgs/[orgSlug]/people/imports/route";
import { POST as mergePost } from "@/app/api/orgs/[orgSlug]/people/merge/route";
import { resetServerEnvCache } from "@/lib/env";
import { MAX_IMPORT_CSV_BYTES } from "@/lib/people/csv-import";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { deriveVersionedToken } from "@/lib/tokens";
import { TEST_TOKEN_SECRETS } from "../../db/helpers";
import {
  APP_ORIGIN,
  CookieJar,
  enrollAndVerifyTotp,
  makeRequest,
  signInUserViaMagicLink,
} from "../stage2/helpers";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
resetServerEnvCache();

function unsubHash(personId: string): string {
  return deriveVersionedToken({
    purpose: "unsubscribe",
    rowId: personId,
    keyVersion: 1,
    secrets: TEST_TOKEN_SECRETS,
  }).tokenHash;
}

function makeMultipartRequest(
  urlPath: string,
  jar: CookieJar,
  formData: FormData,
): NextRequest {
  const headers = new Headers();
  if (jar.hasCookies()) {
    headers.set("cookie", jar.toHeader());
  }
  return new NextRequest(new URL(urlPath, APP_ORIGIN), {
    method: "POST",
    headers,
    body: formData,
  });
}

describe("Batch C3a Stage C3a-2: CSV Import & Admin Dedupe/Merge APIs", () => {
  const admin = createSupabaseAdminClient();
  const createdOrgIds: string[] = [];
  const createdUserIds: string[] = [];

  let orgAId = "";
  let orgASlug = "";
  let orgBId = "";
  let orgBSlug = "";
  let suspId = "";
  let suspSlug = "";

  let adminA!: { id: string; email: string; jar: CookieJar };
  let adminAAal1!: { id: string; email: string; jar: CookieJar };
  let organizerA!: { id: string; email: string; jar: CookieJar };
  let callTimeA!: { id: string; email: string; jar: CookieJar };
  let platAdmin!: { id: string; email: string; jar: CookieJar };
  let supporterUser!: { id: string; email: string; jar: CookieJar };
  let adminB!: { id: string; email: string; jar: CookieJar };

  let tagAId = "";
  let tagBId = "";

  async function createUser(prefix: string) {
    const email = `${prefix}-${randomUUID().slice(0, 8)}@example.com`.toLowerCase();
    const { data, error } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error("createUser failed");
    createdUserIds.push(data.user.id);
    return { id: data.user.id, email };
  }

  async function insertPerson(params: {
    orgId: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string | null;
    notes?: string;
    referralCode?: string | null;
    doNotContact?: boolean;
    doNotCall?: boolean;
    broadcastOptOut?: boolean;
    remindersOptOut?: boolean;
  }) {
    const id = randomUUID();
    const dnc = params.doNotContact ?? false;
    const dncCall = params.doNotCall ?? false;
    const bcastOut = params.broadcastOptOut ?? false;
    const { error } = await admin.from("people").insert({
      id,
      org_id: params.orgId,
      first_name: params.firstName,
      last_name: params.lastName,
      email: (
        params.email ??
        `${params.firstName.toLowerCase().replace(/[^a-z0-9]/g, "")}-${randomUUID().slice(0, 8)}@example.com`
      ).toLowerCase(),
      phone: params.phone === undefined ? null : params.phone,
      notes: params.notes ?? "",
      referral_code: params.referralCode ?? null,
      do_not_contact: dnc,
      do_not_contact_at: dnc ? new Date().toISOString() : null,
      do_not_call: dncCall,
      do_not_call_at: dncCall ? new Date().toISOString() : null,
      reminders_opt_out: params.remindersOptOut ?? false,
      broadcast_opt_out: bcastOut,
      broadcast_opt_out_at: bcastOut ? new Date().toISOString() : null,
      unsubscribe_key_version: 1,
      unsubscribe_token_hash: unsubHash(id),
    });
    if (error) throw error;
    return id;
  }

  beforeAll(async () => {
    orgASlug = `c3a2-a-${randomUUID().slice(0, 8)}`;
    orgBSlug = `c3a2-b-${randomUUID().slice(0, 8)}`;
    suspSlug = `c3a2-s-${randomUUID().slice(0, 8)}`;

    const { data: orgs, error: orgErr } = await admin
      .from("orgs")
      .insert([
        { name: "C3a2 Org A", slug: orgASlug, timezone: "America/New_York", status: "active" },
        { name: "C3a2 Org B", slug: orgBSlug, timezone: "America/New_York", status: "active" },
        {
          name: "C3a2 Suspended",
          slug: suspSlug,
          timezone: "America/New_York",
          status: "suspended",
          suspended_at: new Date().toISOString(),
        },
      ])
      .select("id, slug");
    if (orgErr || !orgs) throw orgErr;

    orgAId = orgs.find((o) => o.slug === orgASlug)!.id;
    orgBId = orgs.find((o) => o.slug === orgBSlug)!.id;
    suspId = orgs.find((o) => o.slug === suspSlug)!.id;
    createdOrgIds.push(orgAId, orgBId, suspId);

    const [aU, a1U, oU, ctU, pU, sU, bU] = await Promise.all([
      createUser("c3a2-adm"),
      createUser("c3a2-adm1"),
      createUser("c3a2-org"),
      createUser("c3a2-ct"),
      createUser("c3a2-plat"),
      createUser("c3a2-sup"),
      createUser("c3a2-admb"),
    ]);

    await admin.from("memberships").insert([
      { org_id: orgAId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: a1U.id, role: "admin", can_call_time: false },
      { org_id: orgAId, user_id: oU.id, role: "organizer", can_call_time: false },
      { org_id: orgAId, user_id: ctU.id, role: "organizer", can_call_time: true },
      { org_id: suspId, user_id: aU.id, role: "admin", can_call_time: false },
      { org_id: orgBId, user_id: bU.id, role: "admin", can_call_time: false },
    ]);
    await admin.from("platform_admins").insert({ user_id: pU.id });

    const suppPersonId = await insertPerson({
      orgId: orgAId,
      firstName: "Portal",
      lastName: "Supporter",
      email: sU.email,
    });
    await admin.from("person_accounts").insert({
      org_id: orgAId,
      person_id: suppPersonId,
      user_id: sU.id,
    });

    const { data: tagRows, error: tagErr } = await admin
      .from("supporter_tags")
      .insert([
        { org_id: orgAId, name: "Canvasser", slug: "canvasser", color: "#5B3E8C" },
        { org_id: orgBId, name: "OrgBTag", slug: "orgb-tag", color: "#2D7A5E" },
      ])
      .select("id, org_id");
    if (tagErr || !tagRows) throw tagErr;
    tagAId = tagRows.find((t) => t.org_id === orgAId)!.id;
    tagBId = tagRows.find((t) => t.org_id === orgBId)!.id;

    const [aJar, a1Jar, oJar, ctJar, pJar, sJar, bJar] = await Promise.all([
      signInUserViaMagicLink(aU.email),
      signInUserViaMagicLink(a1U.email),
      signInUserViaMagicLink(oU.email),
      signInUserViaMagicLink(ctU.email),
      signInUserViaMagicLink(pU.email),
      signInUserViaMagicLink(sU.email),
      signInUserViaMagicLink(bU.email),
    ]);

    await Promise.all([
      enrollAndVerifyTotp(aJar),
      enrollAndVerifyTotp(ctJar),
      enrollAndVerifyTotp(pJar),
      enrollAndVerifyTotp(bJar),
    ]);

    adminA = { ...aU, jar: aJar };
    adminAAal1 = { ...a1U, jar: a1Jar };
    organizerA = { ...oU, jar: oJar };
    callTimeA = { ...ctU, jar: ctJar };
    platAdmin = { ...pU, jar: pJar };
    supporterUser = { ...sU, jar: sJar };
    adminB = { ...bU, jar: bJar };
  });

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await admin.from("orgs").delete().in("id", createdOrgIds);
    }
    for (const uid of createdUserIds) {
      await admin.auth.admin.deleteUser(uid);
    }
  });

  it("enforces RBAC, MFA aal2, Platform Admin read-only, suspended-org, and cross-org guards on all 5 routes", async () => {
    const ctx = { params: Promise.resolve({ orgSlug: orgASlug }) };
    const suspCtx = { params: Promise.resolve({ orgSlug: suspSlug }) };
    const previewBody = {
      filename: "guard.csv",
      conflict_mode: "merge_fill_blanks",
      csv_text: "email,first_name,last_name\ng@example.com,G,User\n",
    };
    const importBody = { ...previewBody, idempotency_key: `guard-${randomUUID()}` };
    const mergeBody = {
      primary_person_id: randomUUID(),
      secondary_person_id: randomUUID(),
    };

    // Unauthenticated -> 401
    for (const res of [
      await importPreviewPost(makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, { method: "POST", json: previewBody }), ctx),
      await importPost(makeRequest(`/api/orgs/${orgASlug}/people/import`, { method: "POST", json: importBody }), ctx),
      await importsGet(makeRequest(`/api/orgs/${orgASlug}/people/imports`), ctx),
      await duplicatesGet(makeRequest(`/api/orgs/${orgASlug}/people/duplicates`), ctx),
      await mergePost(makeRequest(`/api/orgs/${orgASlug}/people/merge`, { method: "POST", json: mergeBody }), ctx),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    // Supporter & cross-org admin -> 403
    for (const jar of [supporterUser.jar, adminB.jar]) {
      expect((await importPreviewPost(makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, { method: "POST", jar, json: previewBody }), ctx)).status).toBe(403);
      expect((await importPost(makeRequest(`/api/orgs/${orgASlug}/people/import`, { method: "POST", jar, json: importBody }), ctx)).status).toBe(403);
      expect((await importsGet(makeRequest(`/api/orgs/${orgASlug}/people/imports`, { jar }), ctx)).status).toBe(403);
      expect((await duplicatesGet(makeRequest(`/api/orgs/${orgASlug}/people/duplicates`, { jar }), ctx)).status).toBe(403);
      expect((await mergePost(makeRequest(`/api/orgs/${orgASlug}/people/merge`, { method: "POST", jar, json: mergeBody }), ctx)).status).toBe(403);
    }

    // Admin at aal1 -> 403 mfa_required across all 5 routes
    for (const res of [
      await importPreviewPost(makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, { method: "POST", jar: adminAAal1.jar, json: previewBody }), ctx),
      await importPost(makeRequest(`/api/orgs/${orgASlug}/people/import`, { method: "POST", jar: adminAAal1.jar, json: importBody }), ctx),
      await importsGet(makeRequest(`/api/orgs/${orgASlug}/people/imports`, { jar: adminAAal1.jar }), ctx),
      await duplicatesGet(makeRequest(`/api/orgs/${orgASlug}/people/duplicates`, { jar: adminAAal1.jar }), ctx),
      await mergePost(makeRequest(`/api/orgs/${orgASlug}/people/merge`, { method: "POST", jar: adminAAal1.jar, json: mergeBody }), ctx),
    ]) {
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("mfa_required");
    }

    // Platform Admin (read-only) -> 200 on imports history, 403 on all others
    expect((await importsGet(makeRequest(`/api/orgs/${orgASlug}/people/imports`, { jar: platAdmin.jar }), ctx)).status).toBe(200);
    expect((await importPreviewPost(makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, { method: "POST", jar: platAdmin.jar, json: previewBody }), ctx)).status).toBe(403);
    expect((await importPost(makeRequest(`/api/orgs/${orgASlug}/people/import`, { method: "POST", jar: platAdmin.jar, json: importBody }), ctx)).status).toBe(403);
    expect((await duplicatesGet(makeRequest(`/api/orgs/${orgASlug}/people/duplicates`, { jar: platAdmin.jar }), ctx)).status).toBe(403);
    expect((await mergePost(makeRequest(`/api/orgs/${orgASlug}/people/merge`, { method: "POST", jar: platAdmin.jar, json: mergeBody }), ctx)).status).toBe(403);

    // Suspended org -> 200 on GET imports & duplicates, 403 org_suspended on POST preview/import/merge
    expect((await importsGet(makeRequest(`/api/orgs/${suspSlug}/people/imports`, { jar: adminA.jar }), suspCtx)).status).toBe(200);
    expect((await duplicatesGet(makeRequest(`/api/orgs/${suspSlug}/people/duplicates`, { jar: adminA.jar }), suspCtx)).status).toBe(200);
    for (const res of [
      await importPreviewPost(makeRequest(`/api/orgs/${suspSlug}/people/import/preview`, { method: "POST", jar: adminA.jar, json: previewBody }), suspCtx),
      await importPost(makeRequest(`/api/orgs/${suspSlug}/people/import`, { method: "POST", jar: adminA.jar, json: importBody }), suspCtx),
      await mergePost(makeRequest(`/api/orgs/${suspSlug}/people/merge`, { method: "POST", jar: adminA.jar, json: mergeBody }), suspCtx),
    ]) {
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("org_suspended");
    }

    // Organizers (aal1 and call_time aal2) -> 403 on duplicates, merge, and merge_overwrite_profile
    for (const jar of [organizerA.jar, callTimeA.jar]) {
      expect((await duplicatesGet(makeRequest(`/api/orgs/${orgASlug}/people/duplicates`, { jar }), ctx)).status).toBe(403);
      expect((await mergePost(makeRequest(`/api/orgs/${orgASlug}/people/merge`, { method: "POST", jar, json: mergeBody }), ctx)).status).toBe(403);
      expect((await importPreviewPost(makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, { method: "POST", jar, json: { ...previewBody, conflict_mode: "merge_overwrite_profile" } }), ctx)).status).toBe(403);
      expect((await importPost(makeRequest(`/api/orgs/${orgASlug}/people/import`, { method: "POST", jar, json: { ...importBody, conflict_mode: "merge_overwrite_profile", idempotency_key: `ow-${randomUUID()}` } }), ctx)).status).toBe(403);
    }
  });

  it("handles preview/import validation consistency, oversized payloads (413), 2,001 rows (400), and header-only CSVs", async () => {
    const ctx = { params: Promise.resolve({ orgSlug: orgASlug }) };

    // Unknown applied_tag_ids (Org B tag) -> 404 on BOTH preview & import
    const badTagPreview = await importPreviewPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          filename: "tags.csv",
          conflict_mode: "merge_fill_blanks",
          applied_tag_ids: [tagBId],
          csv_text: "email,first_name,last_name\na@example.com,A,B\n",
        },
      }),
      ctx,
    );
    expect(badTagPreview.status).toBe(404);
    expect(((await badTagPreview.json()) as { code: string }).code).toBe("not_found");

    const badTagImport = await importPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          filename: "tags.csv",
          conflict_mode: "merge_fill_blanks",
          idempotency_key: `badtag-${randomUUID()}`,
          applied_tag_ids: [tagBId],
          csv_text: "email,first_name,last_name\na@example.com,A,B\n",
        },
      }),
      ctx,
    );
    expect(badTagImport.status).toBe(404);
    expect(((await badTagImport.json()) as { code: string }).code).toBe("not_found");

    // Invalid filename -> 400 validation_error on BOTH preview & import
    for (const badName of ["../escape.csv", "dir/file.csv", "a".repeat(121)]) {
      const pRes = await importPreviewPost(
        makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, {
          method: "POST",
          jar: adminA.jar,
          json: {
            filename: badName,
            conflict_mode: "merge_fill_blanks",
            csv_text: "email,first_name,last_name\na@example.com,A,B\n",
          },
        }),
        ctx,
      );
      expect(pRes.status).toBe(400);
      expect(((await pRes.json()) as { code: string }).code).toBe("validation_error");

      const iRes = await importPost(
        makeRequest(`/api/orgs/${orgASlug}/people/import`, {
          method: "POST",
          jar: adminA.jar,
          json: {
            filename: badName,
            conflict_mode: "merge_fill_blanks",
            idempotency_key: `badname-${randomUUID()}`,
            csv_text: "email,first_name,last_name\na@example.com,A,B\n",
          },
        }),
        ctx,
      );
      expect(iRes.status).toBe(400);
      expect(((await iRes.json()) as { code: string }).code).toBe("validation_error");
    }

    // Oversized JSON body WITHOUT Content-Length -> 413 file_too_large
    const hugeJson = JSON.stringify({
      filename: "huge.csv",
      conflict_mode: "merge_fill_blanks",
      csv_text: `email,notes\na@example.com,${"z".repeat(MAX_IMPORT_CSV_BYTES)}`,
    });
    const hugeReq = new NextRequest(
      new URL(`/api/orgs/${orgASlug}/people/import/preview`, APP_ORIGIN),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: adminA.jar.toHeader(),
        },
        body: hugeJson,
      },
    );
    const hugeRes = await importPreviewPost(hugeReq, ctx);
    expect(hugeRes.status).toBe(413);
    expect(((await hugeRes.json()) as { code: string }).code).toBe("file_too_large");

    // 2,001 rows -> 400 row_limit_exceeded
    const csv2001 = ["email,first_name,last_name"];
    for (let i = 0; i < 2001; i += 1) {
      csv2001.push(`cap${i}@example.com,F,L`);
    }
    const overRowsRes = await importPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          filename: "over2k.csv",
          conflict_mode: "merge_fill_blanks",
          idempotency_key: `over2k-${randomUUID()}`,
          csv_text: csv2001.join("\n"),
        },
      }),
      ctx,
    );
    expect(overRowsRes.status).toBe(400);
    expect(((await overRowsRes.json()) as { code: string }).code).toBe("row_limit_exceeded");

    // Header-only CSV -> consistent 0 rows on both preview and import
    const headerOnlyPreview = await importPreviewPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import/preview`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          filename: "empty-rows.csv",
          conflict_mode: "merge_fill_blanks",
          csv_text: "email,first_name,last_name\r\n",
        },
      }),
      ctx,
    );
    expect(headerOnlyPreview.status).toBe(200);
    expect((await headerOnlyPreview.json()).total_rows).toBe(0);

    const headerOnlyImport = await importPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          filename: "empty-rows.csv",
          conflict_mode: "merge_fill_blanks",
          idempotency_key: `empty-${randomUUID()}`,
          csv_text: "email,first_name,last_name\r\n",
        },
      }),
      ctx,
    );
    expect(headerOnlyImport.status).toBe(200);
    expect((await headerOnlyImport.json()).import.total_rows).toBe(0);
  });

  it("imports multipart RFC 4180 CSV end-to-end with BOM, financial gating, idempotency, one-way opt-outs, and PII-free audit", async () => {
    const ctx = { params: Promise.resolve({ orgSlug: orgASlug }) };

    const existingEmail = `exist-${randomUUID().slice(0, 6)}@example.com`;
    const otherEmail = `other-${randomUUID().slice(0, 6)}@example.com`;
    const newEmail = `ada-${randomUUID().slice(0, 6)}@example.com`;
    const householdEmail = `spouse-${randomUUID().slice(0, 6)}@example.com`;
    const donorEmail = `donor-${randomUUID().slice(0, 6)}@example.com`;
    const badEmailCell = "SECRET-NOT-AN-EMAIL-999";

    const existingId = await insertPerson({
      orgId: orgAId,
      firstName: "Orig",
      lastName: "Supporter",
      email: existingEmail,
      phone: "+12025550111",
    });
    const otherId = await insertPerson({
      orgId: orgAId,
      firstName: "Other",
      lastName: "Record",
      email: otherEmail,
    });
    await admin.from("person_external_ids").insert({
      org_id: orgAId,
      person_id: otherId,
      system: "van",
      external_id: "VAN-CONFLICT-1",
    });

    const csv =
      "\uFEFFemail,first_name,last_name,phone,skills,notes,do_not_contact,external_system,external_id\r\n" +
      `${newEmail},Ada,"Lovelace, PhD",(202) 555-0199,Canvass; Data,"Line 1\r\nLine 2",false,van,VAN-NEW-1\r\n` +
      `${existingEmail},ShouldSkip,Name,(202) 555-0111,,,yes,,\r\n` +
      `${householdEmail},Spouse,Supporter,(202) 555-0111,,,,,\r\n` +
      `${existingEmail},Conflict,Row,,,,,van,VAN-CONFLICT-1\r\n` +
      `${donorEmail},Donor,Row,,,,,actblue,AB-BLOCKED-1\r\n` +
      `${badEmailCell},Bad,Row,,,,,\r\n`;

    // Non-financial organizer preview: actblue row isolated as forbidden_financial_id
    const previewForm = new FormData();
    previewForm.append("file", new File([csv], "supporters-q4.csv", { type: "text/csv" }));
    previewForm.append("conflict_mode", "skip_existing");
    previewForm.append("applied_tag_ids", JSON.stringify([tagAId]));
    const previewRes = await importPreviewPost(
      makeMultipartRequest(`/api/orgs/${orgASlug}/people/import/preview`, organizerA.jar, previewForm),
      ctx,
    );
    expect(previewRes.status).toBe(200);
    const previewData = await previewRes.json();
    expect(previewData.advisory).toBe(true);
    expect(previewData.total_rows).toBe(6);
    expect(previewData.would_create_count).toBe(2); // newEmail + householdEmail
    expect(previewData.would_skip_count).toBe(1); // existingEmail
    expect(previewData.opt_out_updates_count).toBe(1);
    expect(previewData.error_count).toBe(3);
    expect(previewData.row_errors).toEqual([
      { row: 4, field: "external_id", code: "identity_conflict" },
      { row: 5, field: "external_system", code: "forbidden_financial_id" },
      { row: 6, field: "email", code: "invalid_email" },
    ]);
    expect(JSON.stringify(previewData.row_errors)).not.toContain(badEmailCell);

    // Commit import as non-financial organizer
    const idempotencyKey = `c3a2-imp-${randomUUID()}`;
    const makeCommitForm = () => {
      const f = new FormData();
      f.append("file", new File([csv], "supporters-q4.csv", { type: "text/csv" }));
      f.append("conflict_mode", "skip_existing");
      f.append("idempotency_key", idempotencyKey);
      f.append("default_source_code", "csv_launch");
      f.append("applied_tag_ids", JSON.stringify([tagAId]));
      return f;
    };

    const commitRes = await importPost(
      makeMultipartRequest(`/api/orgs/${orgASlug}/people/import`, organizerA.jar, makeCommitForm()),
      ctx,
    );
    expect(commitRes.status).toBe(200);
    const commitData = await commitRes.json();
    expect(commitData.import.created_count).toBe(2);
    expect(commitData.import.skipped_count).toBe(1);
    expect(commitData.import.error_count).toBe(3);
    expect(commitData.import.row_errors).toEqual(previewData.row_errors);

    // Idempotency replay returns identical record without duplicating audit_log
    const replayRes = await importPost(
      makeMultipartRequest(`/api/orgs/${orgASlug}/people/import`, organizerA.jar, makeCommitForm()),
      ctx,
    );
    expect(replayRes.status).toBe(200);
    expect((await replayRes.json()).import.id).toBe(commitData.import.id);

    // Verify new person has Node-derived HMAC unsubscribe_token_hash + normalized phone/skills/notes
    const { data: ada } = await admin
      .from("people")
      .select("id, last_name, phone, skills, notes, source_code, unsubscribe_token_hash, unsubscribe_key_version")
      .eq("org_id", orgAId)
      .eq("email", newEmail)
      .single();
    expect(ada).not.toBeNull();
    expect(ada!.last_name).toBe("Lovelace, PhD");
    expect(ada!.phone).toBe("+12025550199");
    expect(ada!.skills).toEqual(["canvass", "data"]);
    expect(ada!.notes).toBe("Line 1\nLine 2");
    expect(ada!.source_code).toBe("csv_launch");
    expect(ada!.unsubscribe_token_hash).toBe(unsubHash(ada!.id));
    expect(ada!.unsubscribe_key_version).toBe(1);

    // Verify existing person kept profile (skip_existing) but got one-way DNC applied
    const { data: existAfter } = await admin
      .from("people")
      .select("first_name, do_not_contact, do_not_contact_at")
      .eq("id", existingId)
      .single();
    expect(existAfter!.first_name).toBe("Orig");
    expect(existAfter!.do_not_contact).toBe(true);
    expect(existAfter!.do_not_contact_at).not.toBeNull();

    // Verify call_time organizer (aal2) CAN import actblue external ID
    const finRes = await importPost(
      makeRequest(`/api/orgs/${orgASlug}/people/import`, {
        method: "POST",
        jar: callTimeA.jar,
        json: {
          filename: "donors.csv",
          conflict_mode: "merge_fill_blanks",
          idempotency_key: `ct-fin-${randomUUID()}`,
          csv_text: `email,first_name,last_name,external_system,external_id\n${donorEmail},Donor,Allowed,actblue,AB-ALLOWED-1\n`,
        },
      }),
      ctx,
    );
    expect(finRes.status).toBe(200);
    expect((await finRes.json()).import.created_count).toBe(1);

    // Verify PII-free audit_log (no filename, no emails)
    const { data: audits } = await admin
      .from("audit_log")
      .select("action, target_id, metadata")
      .eq("org_id", orgAId)
      .eq("target_id", commitData.import.id);
    expect(audits).toHaveLength(1);
    const metaStr = JSON.stringify(audits![0]!.metadata);
    expect(metaStr).not.toContain("supporters-q4.csv");
    expect(metaStr).not.toContain(newEmail);
    expect(metaStr).not.toContain(badEmailCell);

    // Verify GET /people/imports history returns our records
    const histRes = await importsGet(
      makeRequest(`/api/orgs/${orgASlug}/people/imports?limit=10`, { jar: organizerA.jar }),
      ctx,
    );
    expect(histRes.status).toBe(200);
    const histData = (await histRes.json()) as { imports: Array<{ id: string }> };
    expect(histData.imports.some((r) => r.id === commitData.import.id)).toBe(true);
  });

  it("lists duplicates, maps merge 409 conflicts cleanly, rejects invalid overrides, and merges atomically with PII-free audit", async () => {
    const ctx = { params: Promise.resolve({ orgSlug: orgASlug }) };

    const phonePri = await insertPerson({
      orgId: orgAId,
      firstName: "Maria",
      lastName: "Lopez",
      phone: "+12025550777",
      notes: "Primary note",
      referralCode: "mariaref1",
    });
    const phoneSec = await insertPerson({
      orgId: orgAId,
      firstName: "M.",
      lastName: "Lopez",
      phone: "+12025550777",
      notes: "Secondary note",
      referralCode: "mariaref2",
      broadcastOptOut: true,
    });
    await admin.from("person_external_ids").insert([
      { org_id: orgAId, person_id: phonePri, system: "van", external_id: "VAN-PRI-M" },
      { org_id: orgAId, person_id: phoneSec, system: "van", external_id: "VAN-SEC-M" },
    ]);

    const otherOrgPerson = await insertPerson({
      orgId: orgBId,
      firstName: "Maria",
      lastName: "Lopez",
      phone: "+12025550777",
    });

    const nameA = await insertPerson({
      orgId: orgAId,
      firstName: "Chris",
      lastName: "Taylor",
      email: `chris1-${randomUUID().slice(0, 6)}@example.com`,
    });
    const nameB = await insertPerson({
      orgId: orgAId,
      firstName: "chris",
      lastName: "taylor",
      email: `chris2-${randomUUID().slice(0, 6)}@example.com`,
    });

    // GET /people/duplicates (admin aal2)
    const dupRes = await duplicatesGet(
      makeRequest(`/api/orgs/${orgASlug}/people/duplicates?limit=50`, { jar: adminA.jar }),
      ctx,
    );
    expect(dupRes.status).toBe(200);
    const dupData = (await dupRes.json()) as {
      pairs: Array<{ match_reason: string; person_a: { id: string }; person_b: { id: string } }>;
    };
    expect(dupData.pairs.length).toBeLessThanOrEqual(50);
    expect(
      dupData.pairs.some(
        (p) =>
          p.match_reason === "exact_phone" &&
          [p.person_a.id, p.person_b.id].includes(phonePri) &&
          [p.person_a.id, p.person_b.id].includes(phoneSec),
      ),
    ).toBe(true);
    expect(
      dupData.pairs.some(
        (p) =>
          p.match_reason === "same_name_different_email" &&
          [p.person_a.id, p.person_b.id].includes(nameA) &&
          [p.person_a.id, p.person_b.id].includes(nameB),
      ),
    ).toBe(true);
    // Strict org isolation
    expect(
      dupData.pairs.some(
        (p) => p.person_a.id === otherOrgPerson || p.person_b.id === otherOrgPerson,
      ),
    ).toBe(false);

    // Invalid field_overrides -> 400 validation_error
    const badOverrideRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          primary_person_id: phonePri,
          secondary_person_id: phoneSec,
          field_overrides: { do_not_contact: "primary" },
        },
      }),
      ctx,
    );
    expect(badOverrideRes.status).toBe(400);
    expect(((await badOverrideRes.json()) as { code: string }).code).toBe("validation_error");

    // Cross-org secondary -> 404 not_found
    const crossOrgRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: { primary_person_id: phonePri, secondary_person_id: otherOrgPerson },
      }),
      ctx,
    );
    expect(crossOrgRes.status).toBe(404);
    expect(((await crossOrgRes.json()) as { code: string }).code).toBe("not_found");

    // 409 conflict: active_call_lease
    const { data: session } = await admin
      .from("call_sessions")
      .insert({
        org_id: orgAId,
        session_type: "volunteer_recruitment",
        title: "Lease Guard Test",
        status: "active",
      })
      .select("id")
      .single();
    await admin.from("call_queue_items").insert({
      org_id: orgAId,
      session_id: session!.id,
      session_type: "volunteer_recruitment",
      person_id: nameA,
      status: "leased",
      leased_by: adminA.id,
      lease_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    const leaseConflictRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: { primary_person_id: nameA, secondary_person_id: nameB },
      }),
      ctx,
    );
    expect(leaseConflictRes.status).toBe(409);
    const leaseBody = (await leaseConflictRes.json()) as { code: string; error: string };
    expect(leaseBody.code).toBe("active_call_lease");
    expect(leaseBody.error).toMatch(/call session/i);
    await admin.from("call_sessions").delete().eq("id", session!.id);

    // 409 conflict: dual_portal_accounts & portal_email_mismatch
    const pUser1 = await createUser("c3a2-pa1");
    const pUser2 = await createUser("c3a2-pa2");
    await admin.from("person_accounts").insert([
      { org_id: orgAId, person_id: nameA, user_id: pUser1.id },
      { org_id: orgAId, person_id: nameB, user_id: pUser2.id },
    ]);
    const dualRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: { primary_person_id: nameA, secondary_person_id: nameB },
      }),
      ctx,
    );
    expect(dualRes.status).toBe(409);
    expect(((await dualRes.json()) as { code: string }).code).toBe("dual_portal_accounts");

    await admin.from("person_accounts").delete().eq("org_id", orgAId).eq("person_id", nameA);
    const mismatchRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: { primary_person_id: nameA, secondary_person_id: nameB },
      }),
      ctx,
    );
    expect(mismatchRes.status).toBe(409);
    expect(((await mismatchRes.json()) as { code: string }).code).toBe("portal_email_mismatch");

    // Successful merge with field_overrides adopting secondary's VAN ID
    const secUnsubHash = unsubHash(phoneSec);
    const mergeRes = await mergePost(
      makeRequest(`/api/orgs/${orgASlug}/people/merge`, {
        method: "POST",
        jar: adminA.jar,
        json: {
          primary_person_id: phonePri,
          secondary_person_id: phoneSec,
          field_overrides: {
            first_name: "secondary",
            external_ids: { van: "secondary" },
          },
        },
      }),
      ctx,
    );
    expect(mergeRes.status).toBe(200);
    const mergeData = (await mergeRes.json()) as {
      merged: boolean;
      primary_person_id: string;
      secondary_person_id: string;
      discarded_external_ids: Array<{ system: string; discarded_sha256: string }>;
    };
    expect(mergeData.merged).toBe(true);
    expect(mergeData.primary_person_id).toBe(phonePri);
    expect(mergeData.secondary_person_id).toBe(phoneSec);
    expect(mergeData.discarded_external_ids).toHaveLength(1);
    expect(mergeData.discarded_external_ids[0]!.system).toBe("van");

    // Secondary deleted; primary updated with OR-merged opt-out & merged notes
    const { data: secGone } = await admin.from("people").select("id").eq("id", phoneSec).maybeSingle();
    expect(secGone).toBeNull();

    const { data: priAfter } = await admin
      .from("people")
      .select("first_name, broadcast_opt_out, broadcast_opt_out_at, notes")
      .eq("id", phonePri)
      .single();
    expect(priAfter!.first_name).toBe("M.");
    expect(priAfter!.broadcast_opt_out).toBe(true);
    expect(priAfter!.broadcast_opt_out_at).not.toBeNull();
    expect(priAfter!.notes).toContain("Primary note");
    expect(priAfter!.notes).toContain("Secondary note");

    // Adopted secondary VAN ID preserved
    const { data: vanRow } = await admin
      .from("person_external_ids")
      .select("external_id")
      .eq("org_id", orgAId)
      .eq("person_id", phonePri)
      .eq("system", "van")
      .single();
    expect(vanRow!.external_id).toBe("VAN-SEC-M");

    // Unsubscribe & referral aliases created
    const { data: unsubAlias } = await admin
      .from("person_unsubscribe_aliases")
      .select("person_id")
      .eq("org_id", orgAId)
      .eq("unsubscribe_token_hash", secUnsubHash)
      .single();
    expect(unsubAlias!.person_id).toBe(phonePri);

    const { data: refAlias } = await admin
      .from("person_referral_aliases")
      .select("person_id")
      .eq("org_id", orgAId)
      .eq("referral_code", "mariaref2")
      .single();
    expect(refAlias!.person_id).toBe(phonePri);

    // PII-free audit_log entry
    const { data: mergeAudit } = await admin
      .from("audit_log")
      .select("action, target_id, metadata")
      .eq("org_id", orgAId)
      .eq("action", "person.merged")
      .eq("target_id", phonePri)
      .single();
    expect(mergeAudit).not.toBeNull();
    expect(JSON.stringify(mergeAudit!.metadata)).not.toContain("VAN-PRI-M");
    expect(JSON.stringify(mergeAudit!.metadata)).not.toContain("+12025550777");
  });
});
