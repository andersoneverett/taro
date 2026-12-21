import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const typesFilePath = path.resolve(
  process.cwd(),
  "src/lib/supabase/database.types.ts",
);

function normalize(content: string): string {
  return content.replace(/\r\n/g, "\n").trim();
}

function main(): void {
  const generated = execFileSync(
    "npx",
    ["supabase", "gen", "types", "typescript", "--local"],
    {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
    },
  );

  const committed = readFileSync(typesFilePath, "utf8");

  if (normalize(generated) !== normalize(committed)) {
    console.error(
      "Database types drift detected in src/lib/supabase/database.types.ts.\n" +
        "Run `npm run db:types` against the local Supabase schema and commit the updated file.",
    );
    process.exit(1);
  }

  console.log("Database types are up to date with local Supabase migrations.");
}

main();
