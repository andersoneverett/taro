import { NextResponse, type NextRequest } from "next/server";
import { canAccessOrgFinancials, requireOrgRole } from "@/lib/auth/guards";
import {
  isValidContactMethod,
  isValidExternalSystem,
  isValidImportEmail,
  MAX_IMPORT_ROW_ERRORS,
  MAX_IMPORT_TAGS,
  parseImportRequestPayload,
  type ImportRowError,
  type ImportRowErrorCode,
} from "@/lib/people/csv-import";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import { FINANCIAL_EXTERNAL_ID_SYSTEMS } from "@/lib/validation/supporters";

interface RouteContext {
  params: Promise<{ orgSlug: string }>;
}

const NO_STORE = { "Cache-Control": "no-store" };
const QUERY_CHUNK_SIZE = 200;

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function pushRowError(
  errors: ImportRowError[],
  row: number,
  field: string,
  code: ImportRowErrorCode,
): void {
  if (errors.length < MAX_IMPORT_ROW_ERRORS) {
    errors.push({ row, field, code });
  }
}

function chunkArray<T>(items: ReadonlyArray<T>, size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export async function POST(
  request: NextRequest,
  context: RouteContext,
): Promise<NextResponse> {
  const { orgSlug } = await context.params;
  const guard = await requireOrgRole(request, {
    orgSlug,
    allowedRoles: ["admin", "organizer"],
    requireActiveOrg: true,
  });
  if (!guard.ok) {
    return withNoStore(guard.response);
  }

  const parsed = await parseImportRequestPayload(request, {
    requireIdempotencyKey: false,
  });
  if (!parsed.ok) {
    return guard.applyCookies(
      NextResponse.json(
        { error: parsed.error, code: parsed.code },
        { status: parsed.status, headers: NO_STORE },
      ),
    );
  }

  if (
    parsed.conflictMode === "merge_overwrite_profile" &&
    guard.role !== "admin"
  ) {
    return guard.applyCookies(
      NextResponse.json(
        {
          error:
            "Only workspace admins with MFA enabled can overwrite existing supporter profiles.",
          code: "forbidden",
        },
        { status: 403, headers: NO_STORE },
      ),
    );
  }

  const admin = createSupabaseAdminClient();

  // Verify applied_tag_ids belong to this workspace (matching import_people_batch)
  if (parsed.appliedTagIds.length > 0) {
    const { data: tagRows, error: tagErr } = await admin
      .from("supporter_tags")
      .select("id")
      .eq("org_id", guard.org.id)
      .in("id", parsed.appliedTagIds);

    if (tagErr) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "Something went wrong while checking the selected tags. Please try again.",
            code: "server_error",
          },
          { status: 500, headers: NO_STORE },
        ),
      );
    }

    if ((tagRows?.length ?? 0) !== parsed.appliedTagIds.length) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error: "One or more selected tags could not be found in this workspace.",
            code: "not_found",
          },
          { status: 404, headers: NO_STORE },
        ),
      );
    }
  }

  const canFinancial = canAccessOrgFinancials(guard.auth, guard.org.id);

  const distinctEmails = new Set<string>();
  const extIdsBySystem = new Map<string, Set<string>>();

  for (const item of parsed.rows) {
    if (isValidImportEmail(item.row.email)) {
      distinctEmails.add(item.row.email);
    }
    if (
      item.row.external_system &&
      item.row.external_id &&
      isValidExternalSystem(item.row.external_system)
    ) {
      let set = extIdsBySystem.get(item.row.external_system);
      if (!set) {
        set = new Set<string>();
        extIdsBySystem.set(item.row.external_system, set);
      }
      set.add(item.row.external_id);
    }
  }

  // Track existing & intra-batch identity mappings (email -> personKey, system:extId -> personKey)
  const emailToPersonKey = new Map<string, string>();
  const extPairToPersonKey = new Map<string, string>(); // `${system}:${external_id}` -> personKey
  const personSystemToExtId = new Map<string, string>(); // `${personKey}:${system}` -> external_id
  const matchedPersonIds = new Set<string>();

  for (const chunk of chunkArray([...distinctEmails], QUERY_CHUNK_SIZE)) {
    const { data, error } = await admin
      .from("people")
      .select("id, email")
      .eq("org_id", guard.org.id)
      .in("email", chunk);

    if (error) {
      return guard.applyCookies(
        NextResponse.json(
          {
            error:
              "Something went wrong while previewing this import. Please try again.",
            code: "server_error",
          },
          { status: 500, headers: NO_STORE },
        ),
      );
    }

    for (const row of data ?? []) {
      const email = row.email.toLowerCase();
      emailToPersonKey.set(email, row.id);
      matchedPersonIds.add(row.id);
    }
  }

  for (const [system, idSet] of extIdsBySystem.entries()) {
    for (const chunk of chunkArray([...idSet], QUERY_CHUNK_SIZE)) {
      const { data, error } = await admin
        .from("person_external_ids")
        .select("person_id, system, external_id")
        .eq("org_id", guard.org.id)
        .eq("system", system)
        .in("external_id", chunk);

      if (error) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "Something went wrong while previewing this import. Please try again.",
              code: "server_error",
            },
            { status: 500, headers: NO_STORE },
          ),
        );
      }

      for (const row of data ?? []) {
        extPairToPersonKey.set(`${row.system}:${row.external_id}`, row.person_id);
        personSystemToExtId.set(`${row.person_id}:${row.system}`, row.external_id);
        matchedPersonIds.add(row.person_id);
      }
    }
  }

  // Load existing external IDs for email-matched people so we detect external_id_conflict accurately
  if (extIdsBySystem.size > 0 && matchedPersonIds.size > 0) {
    const systems = [...extIdsBySystem.keys()];
    for (const chunk of chunkArray([...matchedPersonIds], QUERY_CHUNK_SIZE)) {
      const { data, error } = await admin
        .from("person_external_ids")
        .select("person_id, system, external_id")
        .eq("org_id", guard.org.id)
        .in("person_id", chunk)
        .in("system", systems);

      if (error) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "Something went wrong while previewing this import. Please try again.",
              code: "server_error",
            },
            { status: 500, headers: NO_STORE },
          ),
        );
      }

      for (const row of data ?? []) {
        personSystemToExtId.set(`${row.person_id}:${row.system}`, row.external_id);
      }
    }
  }

  // Load existing tag sets for matched people when applying tags
  const existingTagsByPerson = new Map<string, Set<string>>();
  if (parsed.appliedTagIds.length > 0 && matchedPersonIds.size > 0) {
    for (const chunk of chunkArray([...matchedPersonIds], QUERY_CHUNK_SIZE)) {
      const { data, error } = await admin
        .from("person_tags")
        .select("person_id, tag_id")
        .eq("org_id", guard.org.id)
        .in("person_id", chunk);

      if (error) {
        return guard.applyCookies(
          NextResponse.json(
            {
              error:
                "Something went wrong while previewing this import. Please try again.",
              code: "server_error",
            },
            { status: 500, headers: NO_STORE },
          ),
        );
      }

      for (const row of data ?? []) {
        let tagSet = existingTagsByPerson.get(row.person_id);
        if (!tagSet) {
          tagSet = new Set<string>();
          existingTagsByPerson.set(row.person_id, tagSet);
        }
        tagSet.add(row.tag_id);
      }
    }
  }

  let wouldCreateCount = 0;
  let wouldMergeCount = 0;
  let wouldSkipCount = 0;
  let errorCount = 0;
  let optOutUpdatesCount = 0;
  const rowErrors: ImportRowError[] = [];

  for (let i = 0; i < parsed.rows.length; i += 1) {
    const rowNumber = i + 1;
    const { row, meta } = parsed.rows[i]!;

    if (meta.rawRowInvalid) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "row", "constraint_violation");
      continue;
    }

    if (!isValidImportEmail(row.email)) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "email", "invalid_email");
      continue;
    }

    if (meta.phoneInvalid) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "phone", "invalid_phone");
      continue;
    }

    if (
      row.preferred_contact_method !== null &&
      !isValidContactMethod(row.preferred_contact_method)
    ) {
      errorCount += 1;
      pushRowError(
        rowErrors,
        rowNumber,
        "preferred_contact_method",
        "invalid_contact_method",
      );
      continue;
    }

    const hasExtSystem = row.external_system !== null;
    const hasExtId = row.external_id !== null;
    if (hasExtSystem !== hasExtId) {
      errorCount += 1;
      pushRowError(
        rowErrors,
        rowNumber,
        "external_system",
        "invalid_external_system",
      );
      continue;
    }

    if (row.external_system !== null && row.external_id !== null) {
      if (!isValidExternalSystem(row.external_system)) {
        errorCount += 1;
        pushRowError(
          rowErrors,
          rowNumber,
          "external_system",
          "invalid_external_system",
        );
        continue;
      }
      if (row.external_id.length > 64) {
        errorCount += 1;
        pushRowError(rowErrors, rowNumber, "external_id", "constraint_violation");
        continue;
      }
      if (
        FINANCIAL_EXTERNAL_ID_SYSTEMS.has(row.external_system) &&
        !canFinancial
      ) {
        errorCount += 1;
        pushRowError(
          rowErrors,
          rowNumber,
          "external_system",
          "forbidden_financial_id",
        );
        continue;
      }
    }

    if (meta.skillsInvalid) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "skills", "constraint_violation");
      continue;
    }
    if (meta.availabilityInvalid) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "availability", "constraint_violation");
      continue;
    }
    if (meta.interestsInvalid) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "interests", "constraint_violation");
      continue;
    }

    const emailMatch = emailToPersonKey.get(row.email) ?? null;
    const extMatch =
      row.external_system && row.external_id
        ? (extPairToPersonKey.get(`${row.external_system}:${row.external_id}`) ??
          null)
        : null;

    if (emailMatch !== null && extMatch !== null && emailMatch !== extMatch) {
      errorCount += 1;
      pushRowError(rowErrors, rowNumber, "external_id", "identity_conflict");
      continue;
    }

    const hasOptOut =
      row.do_not_contact ||
      row.do_not_call ||
      row.reminders_opt_out ||
      row.broadcast_opt_out;

    const targetKey = emailMatch ?? extMatch;
    if (targetKey !== null) {
      if (hasOptOut) {
        optOutUpdatesCount += 1;
      }

      if (parsed.conflictMode === "skip_existing") {
        wouldSkipCount += 1;
        continue;
      }

      if (row.external_system && row.external_id) {
        const existingExtId = personSystemToExtId.get(
          `${targetKey}:${row.external_system}`,
        );
        if (existingExtId && existingExtId !== row.external_id) {
          errorCount += 1;
          pushRowError(
            rowErrors,
            rowNumber,
            "external_id",
            "external_id_conflict",
          );
          continue;
        }
      }

      if (parsed.appliedTagIds.length > 0) {
        const currentTags = existingTagsByPerson.get(targetKey) ?? new Set<string>();
        const union = new Set<string>(currentTags);
        for (const tagId of parsed.appliedTagIds) {
          union.add(tagId);
        }
        if (union.size > MAX_IMPORT_TAGS) {
          errorCount += 1;
          pushRowError(rowErrors, rowNumber, "tags", "tag_limit_exceeded");
          continue;
        }
        existingTagsByPerson.set(targetKey, union);
      }

      if (row.external_system && row.external_id) {
        const pairKey = `${row.external_system}:${row.external_id}`;
        if (!extPairToPersonKey.has(pairKey)) {
          extPairToPersonKey.set(pairKey, targetKey);
          personSystemToExtId.set(
            `${targetKey}:${row.external_system}`,
            row.external_id,
          );
        }
      }

      wouldMergeCount += 1;
      continue;
    }

    // New person
    if (!row.first_name || !row.last_name) {
      errorCount += 1;
      pushRowError(
        rowErrors,
        rowNumber,
        !row.first_name ? "first_name" : "last_name",
        "missing_name",
      );
      continue;
    }

    const syntheticKey = `new:${rowNumber}`;
    emailToPersonKey.set(row.email, syntheticKey);
    if (row.external_system && row.external_id) {
      extPairToPersonKey.set(
        `${row.external_system}:${row.external_id}`,
        syntheticKey,
      );
      personSystemToExtId.set(
        `${syntheticKey}:${row.external_system}`,
        row.external_id,
      );
    }
    if (parsed.appliedTagIds.length > 0) {
      existingTagsByPerson.set(syntheticKey, new Set(parsed.appliedTagIds));
    }
    if (hasOptOut) {
      optOutUpdatesCount += 1;
    }
    wouldCreateCount += 1;
  }

  return guard.applyCookies(
    NextResponse.json(
      {
        advisory: true,
        headers: parsed.headers,
        total_rows: parsed.rows.length,
        would_create_count: wouldCreateCount,
        would_merge_count: wouldMergeCount,
        would_skip_count: wouldSkipCount,
        error_count: errorCount,
        opt_out_updates_count: optOutUpdatesCount,
        row_errors: rowErrors,
      },
      { status: 200, headers: NO_STORE },
    ),
  );
}
