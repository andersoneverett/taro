import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import dotenv from "dotenv";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "../src/lib/supabase/database.types";
import { deriveVersionedToken } from "../src/lib/tokens";
import { assertSafeDemoResetTarget } from "./lib/demo-reset-guard";

// Load .env.local first, then fall back to .env (without overriding explicit shell env).
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

function parseDemoTokenConfig(): {
  supabaseUrl: string;
  serviceRoleKey: string;
  secrets: Record<string, string>;
  currentVersion: number;
} {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  assertSafeDemoResetTarget({
    nodeEnv: process.env.NODE_ENV,
    supabaseUrl,
  });

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceRoleKey) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is required for db:reset:demo.");
  }

  const rawSecretsJson = process.env.TOKEN_SECRETS_JSON?.trim();
  if (!rawSecretsJson) {
    throw new Error("TOKEN_SECRETS_JSON is required for db:reset:demo.");
  }

  let parsedSecrets: unknown;
  try {
    parsedSecrets = JSON.parse(rawSecretsJson);
  } catch {
    throw new Error("TOKEN_SECRETS_JSON must be valid JSON.");
  }

  if (
    typeof parsedSecrets !== "object" ||
    parsedSecrets === null ||
    Array.isArray(parsedSecrets)
  ) {
    throw new Error("TOKEN_SECRETS_JSON must be a JSON object.");
  }

  const currentVersionRaw = process.env.TOKEN_SECRET_CURRENT_VERSION?.trim();
  if (!currentVersionRaw || !/^[1-9]\d*$/.test(currentVersionRaw)) {
    throw new Error(
      "TOKEN_SECRET_CURRENT_VERSION must be a positive integer.",
    );
  }
  const currentVersion = Number.parseInt(currentVersionRaw, 10);
  const secrets = parsedSecrets as Record<string, string>;
  const secretForCurrent = secrets[String(currentVersion)];
  if (!secretForCurrent || !/^[0-9a-fA-F]{64}$/.test(secretForCurrent)) {
    throw new Error(
      `TOKEN_SECRETS_JSON must contain a valid 64-hex secret for version ${currentVersion}.`,
    );
  }

  return { supabaseUrl, serviceRoleKey, secrets, currentVersion };
}

const DEMO_TIMEZONE = "America/New_York";

function isMajorUsHoliday(year: number, month: number, day: number): boolean {
  // New Year's Day, Independence Day, Christmas Eve/Day
  if ((month === 1 && day === 1) || (month === 7 && day === 4)) {
    return true;
  }
  if (month === 12 && (day === 24 || day === 25)) {
    return true;
  }
  // Thanksgiving (4th Thursday of November)
  if (month === 11) {
    const firstOfNovWeekday = new Date(Date.UTC(year, 10, 1)).getUTCDay();
    const firstThu = 1 + ((4 - firstOfNovWeekday + 7) % 7);
    const fourthThu = firstThu + 21;
    if (day === fourthThu) {
      return true;
    }
  }
  return false;
}

/**
 * Converts a wall-clock date/time in America/New_York to an ISO UTC timestamp.
 */
function easternWallTimeToIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): string {
  // Start with a UTC guess (EST = UTC-5) and adjust using Intl offset so DST is exact.
  const guessMs = Date.UTC(year, month - 1, day, hour + 5, minute, 0);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: DEMO_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(guessMs));
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  const actualHour = get("hour") === 24 ? 0 : get("hour");
  const actualAsUtcMs = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    actualHour,
    get("minute"),
    0,
  );
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const diffMs = targetAsUtcMs - actualAsUtcMs;
  return new Date(guessMs + diffMs).toISOString();
}

function findWeekdayCalendarDate(
  base: Date,
  targetWeekday: number,
  direction: "past" | "future",
  minDaysOffset: number,
): { year: number; month: number; day: number } {
  const step = direction === "future" ? 1 : -1;
  const cursor = new Date(
    Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()),
  );
  cursor.setUTCDate(cursor.getUTCDate() + step * minDaysOffset);
  for (let i = 0; i < 30; i += 1) {
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    if (cursor.getUTCDay() === targetWeekday && !isMajorUsHoliday(year, month, day)) {
      return { year, month, day };
    }
    cursor.setUTCDate(cursor.getUTCDate() + step);
  }
  return {
    year: cursor.getUTCFullYear(),
    month: cursor.getUTCMonth() + 1,
    day: cursor.getUTCDate(),
  };
}

async function main(): Promise<void> {
  const { supabaseUrl, serviceRoleKey, secrets, currentVersion } =
    parseDemoTokenConfig();

  // Reset local Supabase database and re-apply all migrations.
  execFileSync("npx", ["supabase", "db", "reset", "--local"], {
    stdio: "inherit",
  });

  const supabase = createClient<Database>(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  // 1. Create demo organization (is_demo = true; no placeholder Donate URL)
  const { data: org, error: orgError } = await supabase
    .from("orgs")
    .insert({
      name: "Maple Valley Neighbors",
      slug: "maple-valley-neighbors",
      brand_color: "#5B3E8C",
      timezone: DEMO_TIMEZONE,
      external_donate_url: null,
      status: "active",
      is_demo: true,
    })
    .select("id")
    .single();

  if (orgError || !org) {
    throw new Error(`Failed to seed demo org: ${orgError?.message ?? "unknown"}`);
  }

  const { error: settingsError } = await supabase
    .from("org_private_settings")
    .insert({
      org_id: org.id,
      contact_email: "contact@example.com",
    });
  if (settingsError) {
    throw new Error(`Failed to seed org_private_settings: ${settingsError.message}`);
  }

  // 2. Create demo admin user + membership
  const { data: adminUserData, error: adminUserError } =
    await supabase.auth.admin.createUser({
      email: "admin@example.com",
      password: `${randomUUID()}${randomUUID()}`,
      email_confirm: true,
      user_metadata: { display_name: "Demo Admin" },
    });

  if (adminUserError || !adminUserData.user) {
    throw new Error(
      `Failed to seed demo admin user: ${adminUserError?.message ?? "unknown"}`,
    );
  }

  const { error: membershipError } = await supabase.from("memberships").insert({
    user_id: adminUserData.user.id,
    org_id: org.id,
    role: "admin",
  });
  if (membershipError) {
    throw new Error(`Failed to seed demo membership: ${membershipError.message}`);
  }

  // 3. Create 3 published events covering public address, private address, and virtual join_url
  const { data: events, error: eventsError } = await supabase
    .from("events")
    .insert([
      {
        org_id: org.id,
        created_by: adminUserData.user.id,
        title: "Saturday Precinct 4 Canvass",
        description:
          "Join neighbors to knock doors and listen to voters. Comfortable shoes recommended.",
        event_type: "canvass",
        location_type: "in_person",
        address_text: "100 Main St, Maple Valley, OH 43000",
        address_public: true,
        visibility: "public",
        status: "published",
        host_name: "Jordan Rivera",
      },
      {
        org_id: org.id,
        created_by: adminUserData.user.id,
        title: "Neighborhood House Meeting",
        description:
          "Small-group conversation on local school funding. Exact address shared after RSVP.",
        event_type: "meeting",
        location_type: "in_person",
        address_text: "242 Oak Ridge Ln, Maple Valley, OH 43000",
        address_public: false,
        visibility: "public",
        status: "published",
        host_name: "Samira Patel",
      },
      {
        org_id: org.id,
        created_by: adminUserData.user.id,
        title: "Evening Voter Phonebank",
        description:
          "Call neighbors from home to remind them about upcoming deadlines. Script provided.",
        event_type: "phonebank",
        location_type: "virtual",
        address_text: null,
        address_public: false,
        visibility: "public",
        status: "published",
        host_name: "Alex Chen",
      },
    ])
    .select("id, title");

  if (eventsError || !events || events.length !== 3) {
    throw new Error(
      `Failed to seed demo events: ${eventsError?.message ?? "unexpected count"}`,
    );
  }

  const canvassEvent = events.find((e) => e.title.includes("Canvass"));
  const meetingEvent = events.find((e) => e.title.includes("House Meeting"));
  const phonebankEvent = events.find((e) => e.title.includes("Phonebank"));
  if (!canvassEvent || !meetingEvent || !phonebankEvent) {
    throw new Error("Failed to resolve seeded demo events by title.");
  }

  const { error: privateDetailsError } = await supabase
    .from("event_private_details")
    .insert({
      event_id: phonebankEvent.id,
      org_id: org.id,
      join_url: "https://meet.example.com/maple-valley-phonebank",
    });
  if (privateDetailsError) {
    throw new Error(
      `Failed to seed event_private_details: ${privateDetailsError.message}`,
    );
  }

  // 4. Create realistic daytime/early-evening shifts in America/New_York
  //    with weekday names matching their titles and avoiding major US holidays.
  const now = new Date();
  const pastSaturday = findWeekdayCalendarDate(now, 6, "past", 1);
  const upcomingSaturday = findWeekdayCalendarDate(now, 6, "future", 1);
  const upcomingTuesday = findWeekdayCalendarDate(now, 2, "future", 1);
  const upcomingThursday = findWeekdayCalendarDate(now, 4, "future", 1);

  const { data: shifts, error: shiftsError } = await supabase
    .from("shifts")
    .insert([
      {
        org_id: org.id,
        event_id: canvassEvent.id,
        starts_at: easternWallTimeToIso(
          pastSaturday.year,
          pastSaturday.month,
          pastSaturday.day,
          10,
          0,
        ),
        ends_at: easternWallTimeToIso(
          pastSaturday.year,
          pastSaturday.month,
          pastSaturday.day,
          13,
          0,
        ),
        capacity: 15,
        status: "active",
      },
      {
        org_id: org.id,
        event_id: canvassEvent.id,
        starts_at: easternWallTimeToIso(
          upcomingSaturday.year,
          upcomingSaturday.month,
          upcomingSaturday.day,
          10,
          0,
        ),
        ends_at: easternWallTimeToIso(
          upcomingSaturday.year,
          upcomingSaturday.month,
          upcomingSaturday.day,
          13,
          0,
        ),
        capacity: 12,
        status: "active",
      },
      {
        org_id: org.id,
        event_id: meetingEvent.id,
        starts_at: easternWallTimeToIso(
          upcomingTuesday.year,
          upcomingTuesday.month,
          upcomingTuesday.day,
          18,
          0,
        ),
        ends_at: easternWallTimeToIso(
          upcomingTuesday.year,
          upcomingTuesday.month,
          upcomingTuesday.day,
          20,
          0,
        ),
        capacity: 20,
        status: "active",
      },
      {
        org_id: org.id,
        event_id: phonebankEvent.id,
        starts_at: easternWallTimeToIso(
          upcomingThursday.year,
          upcomingThursday.month,
          upcomingThursday.day,
          17,
          30,
        ),
        ends_at: easternWallTimeToIso(
          upcomingThursday.year,
          upcomingThursday.month,
          upcomingThursday.day,
          19,
          30,
        ),
        capacity: null,
        status: "active",
      },
    ])
    .select("id, event_id, starts_at");

  if (shiftsError || !shifts || shifts.length !== 4) {
    throw new Error(
      `Failed to seed demo shifts: ${shiftsError?.message ?? "unexpected count"}`,
    );
  }

  const pastCanvassShift = shifts[0]!;
  const upcomingCanvassShift = shifts[1]!;
  const meetingShift = shifts[2]!;
  const phonebankShift = shifts[3]!;

  // 5. Create synthetic @example.com people with pre-generated UUIDs & HMAC hashes
  const personSpecs = [
    { first_name: "Casey", last_name: "Morgan", email: "casey.morgan@example.com", phone: "+12025550101" },
    { first_name: "Devon", last_name: "Brooks", email: "devon.brooks@example.com", phone: "+12025550102" },
    { first_name: "Elena", last_name: "Vargas", email: "elena.vargas@example.com", phone: null },
    { first_name: "Noah", last_name: "Kim", email: "noah.kim@example.com", phone: "+12025550104" },
    { first_name: "Priya", last_name: "Nair", email: "priya.nair@example.com", phone: "+12025550105" },
    { first_name: "Taylor", last_name: "Grant", email: "taylor.grant@example.com", phone: null },
  ];

  const peopleRows = personSpecs.map((spec) => {
    const id = randomUUID();
    const unsubToken = deriveVersionedToken({
      purpose: "unsubscribe",
      keyVersion: currentVersion,
      rowId: id,
      secrets,
    });
    return {
      id,
      org_id: org.id,
      first_name: spec.first_name,
      last_name: spec.last_name,
      email: spec.email.toLowerCase(),
      phone: spec.phone,
      reminders_opt_out: false,
      sms_consent: false,
      unsubscribe_key_version: currentVersion,
      unsubscribe_token_hash: unsubToken.tokenHash,
    };
  });

  const { error: peopleError } = await supabase.from("people").insert(peopleRows);
  if (peopleError) {
    throw new Error(`Failed to seed demo people: ${peopleError.message}`);
  }

  // 6. Seed RSVPs across confirmed, attended, no_show, and cancelled
  const rsvpRows: Database["public"]["Tables"]["rsvps"]["Insert"][] = [
    {
      org_id: org.id,
      event_id: canvassEvent.id,
      shift_id: pastCanvassShift.id,
      person_id: peopleRows[0]!.id,
      status: "attended",
    },
    {
      org_id: org.id,
      event_id: canvassEvent.id,
      shift_id: pastCanvassShift.id,
      person_id: peopleRows[1]!.id,
      status: "no_show",
    },
    {
      org_id: org.id,
      event_id: canvassEvent.id,
      shift_id: upcomingCanvassShift.id,
      person_id: peopleRows[2]!.id,
      status: "confirmed",
    },
    {
      org_id: org.id,
      event_id: canvassEvent.id,
      shift_id: upcomingCanvassShift.id,
      person_id: peopleRows[3]!.id,
      status: "cancelled",
    },
    {
      org_id: org.id,
      event_id: meetingEvent.id,
      shift_id: meetingShift.id,
      person_id: peopleRows[4]!.id,
      status: "confirmed",
    },
    {
      org_id: org.id,
      event_id: phonebankEvent.id,
      shift_id: phonebankShift.id,
      person_id: peopleRows[5]!.id,
      status: "confirmed",
    },
    {
      org_id: org.id,
      event_id: phonebankEvent.id,
      shift_id: phonebankShift.id,
      person_id: peopleRows[0]!.id,
      status: "confirmed",
    },
  ];

  const { error: rsvpsError } = await supabase.from("rsvps").insert(rsvpRows);
  if (rsvpsError) {
    throw new Error(`Failed to seed demo rsvps: ${rsvpsError.message}`);
  }

  // 7. Seed event_manage_tokens for active event/person pairs
  const managePairs = [
    { event_id: canvassEvent.id, person_id: peopleRows[0]!.id },
    { event_id: canvassEvent.id, person_id: peopleRows[2]!.id },
    { event_id: meetingEvent.id, person_id: peopleRows[4]!.id },
    { event_id: phonebankEvent.id, person_id: peopleRows[5]!.id },
    { event_id: phonebankEvent.id, person_id: peopleRows[0]!.id },
  ];

  const tokenRows = managePairs.map((pair) => {
    const id = randomUUID();
    const manageToken = deriveVersionedToken({
      purpose: "manage",
      keyVersion: currentVersion,
      rowId: id,
      secrets,
    });
    return {
      id,
      org_id: org.id,
      event_id: pair.event_id,
      person_id: pair.person_id,
      key_version: currentVersion,
      token_hash: manageToken.tokenHash,
    };
  });

  const { error: tokenError } = await supabase
    .from("event_manage_tokens")
    .insert(tokenRows);
  if (tokenError) {
    throw new Error(
      `Failed to seed demo event_manage_tokens: ${tokenError.message}`,
    );
  }

  // Output ONLY non-PII aggregate counts.
  console.log(
    JSON.stringify({
      status: "ok",
      action: "db:reset:demo",
      seeded: {
        orgs: 1,
        admins: 1,
        events: events.length,
        shifts: shifts.length,
        people: peopleRows.length,
        rsvps: rsvpRows.length,
        event_manage_tokens: tokenRows.length,
      },
    }),
  );
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  process.exit(1);
});
