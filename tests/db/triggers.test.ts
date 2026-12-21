import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAdminClient, uniqueSlug, withPgClient } from "./helpers";

describe("Stage 1 last-admin trigger on memberships", () => {
  it("prevents deleting, demoting, or moving the last admin while allowing org-delete cascades", async () => {
    const admin = createAdminClient();
    const u1 = await admin.auth.admin.createUser({
      email: `trig-admin1-${randomUUID()}@example.com`,
      email_confirm: true,
    });
    const u2 = await admin.auth.admin.createUser({
      email: `trig-admin2-${randomUUID()}@example.com`,
      email_confirm: true,
    });
    const u3 = await admin.auth.admin.createUser({
      email: `trig-org-${randomUUID()}@example.com`,
      email_confirm: true,
    });

    const user1 = u1.data.user!.id;
    const user2 = u2.data.user!.id;
    const user3 = u3.data.user!.id;

    try {
      await withPgClient(async (pg) => {
        const orgA = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Trigger Org A', $1, 'America/New_York') RETURNING id`,
            [uniqueSlug("triga")],
          )
        ).rows[0]!.id;
        const orgB = (
          await pg.query<{ id: string }>(
            `INSERT INTO public.orgs (name, slug, timezone) VALUES ('Trigger Org B', $1, 'America/New_York') RETURNING id`,
            [uniqueSlug("trigb")],
          )
        ).rows[0]!.id;

        try {
          await pg.query(
            `INSERT INTO public.memberships (user_id, org_id, role)
             VALUES ($1, $2, 'admin'), ($3, $2, 'organizer')`,
            [user1, orgA, user3],
          );

          // Cannot delete last admin
          await expect(
            pg.query(
              `DELETE FROM public.memberships WHERE org_id = $1 AND user_id = $2`,
              [orgA, user1],
            ),
          ).rejects.toThrow(/last remaining admin/);

          // Cannot demote last admin
          await expect(
            pg.query(
              `UPDATE public.memberships SET role = 'organizer' WHERE org_id = $1 AND user_id = $2`,
              [orgA, user1],
            ),
          ).rejects.toThrow(/last remaining admin/);

          // Cannot move last admin to another org
          await expect(
            pg.query(
              `UPDATE public.memberships SET org_id = $1 WHERE org_id = $2 AND user_id = $3`,
              [orgB, orgA, user1],
            ),
          ).rejects.toThrow(/last remaining admin/);

          // Can freely remove organizer
          await pg.query(
            `DELETE FROM public.memberships WHERE org_id = $1 AND user_id = $2`,
            [orgA, user3],
          );

          // Add second admin -> removing first succeeds, single-statement delete of both fails
          await pg.query(
            `INSERT INTO public.memberships (user_id, org_id, role) VALUES ($1, $2, 'admin')`,
            [user2, orgA],
          );

          await expect(
            pg.query(
              `DELETE FROM public.memberships WHERE org_id = $1 AND role = 'admin'`,
              [orgA],
            ),
          ).rejects.toThrow(/last remaining admin/);

          // Removing one when two exist succeeds
          await pg.query(
            `DELETE FROM public.memberships WHERE org_id = $1 AND user_id = $2`,
            [orgA, user1],
          );

          // Cascading DELETE FROM orgs succeeds even with only 1 admin left
          await pg.query(`DELETE FROM public.orgs WHERE id = $1`, [orgA]);
        } finally {
          await pg.query(`DELETE FROM public.orgs WHERE id = ANY($1::uuid[])`, [
            [orgA, orgB],
          ]);
        }
      });
    } finally {
      await admin.auth.admin.deleteUser(user1);
      await admin.auth.admin.deleteUser(user2);
      await admin.auth.admin.deleteUser(user3);
    }
  });
});
