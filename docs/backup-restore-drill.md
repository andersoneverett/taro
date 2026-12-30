# Taro Backup & Restore Drill Runbook (Open Beta)

- **Target Environment:** Supabase Free (Postgres + Storage `taro-public-media`), \$0 incremental SaaS cost
- **RPO (Recovery Point Objective):** **24 hours** (daily automated logical dump + pre-migration manual snapshots)
- **RTO (Recovery Time Objective):** **< 2 hours** from incident declaration to verified traffic resumption
- **Owner:** Platform Operator

---

## 1. Scheduled Encrypted Off-Site Backups

Because Supabase Free does not include Point-in-Time Recovery (PITR), Taro maintains scheduled encrypted off-site copies of both Postgres and uploaded public media.

### 1.1 Postgres Logical Dump (Daily + Pre-Migration)
Run daily via a private CI schedule (or dedicated operator machine) using the direct Postgres connection string (`DATABASE_URL_BACKUP`, stored strictly as an encrypted secret):

```bash
BACKUP_STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="taro-db-${BACKUP_STAMP}.dump"

# 1. Logical dump in custom compressed format (includes schemas: public, private, auth, storage metadata)
pg_dump --format=custom --no-owner --no-acl \
  --schema=public --schema=private --schema=auth \
  "$DATABASE_URL_BACKUP" > "$OUT_FILE"

# 2. Encrypt at rest with age (public key stored in backup job; private key kept offline by operator)
age -r "$BACKUP_AGE_PUBLIC_KEY" -o "${OUT_FILE}.age" "$OUT_FILE"
rm -f "$OUT_FILE"

# 3. Upload encrypted artifact to off-site S3-compatible bucket (e.g., Cloudflare R2 free tier, private bucket)
# Retain: 14 daily dumps + 4 weekly dumps + pre-migration snapshots
```

### 1.2 Supabase Storage (`taro-public-media`) Mirror
Mirror public sanitized WebP logos and event hero images daily into a separate private off-site prefix (`media/taro-public-media/`). Because all uploads are server-generated `{org_id}/{uuid}.webp` create-only objects, incremental sync is fast and idempotent.

---

## 2. Step-by-Step Restore Drill Procedure

Perform this drill **before open beta launch** and **at least quarterly** thereafter against a clean local or staging Postgres instance (never against production):

1. **Fetch & decrypt the latest backup artifact:**
   ```bash
   age -d -i "$BACKUP_AGE_PRIVATE_KEY" \
     -o restore-drill.dump "taro-db-${BACKUP_STAMP}.dump.age"
   ```
2. **Verify archive integrity before restoring:**
   ```bash
   pg_restore --list restore-drill.dump | head -n 40
   ```
3. **Restore into a clean target database:**
   ```bash
   pg_restore --clean --if-exists --no-owner --no-acl \
     --dbname="$TARGET_RESTORE_DB_URL" restore-drill.dump
   ```
4. **Apply any migrations newer than the snapshot** (if recovering across a schema change) and regenerate/verify `db:types:check`.
5. **Restore `taro-public-media` Storage objects** from the off-site mirror into the target bucket, keeping `X-Content-Type-Options: nosniff` and fixed `image/webp` content type.
6. **Run baseline integrity queries:**
   ```sql
   SELECT count(*) AS orgs FROM public.orgs;
   SELECT count(*) AS people FROM public.people;
   SELECT count(*) AS suppressions FROM public.email_suppressions;
   SELECT count(*) AS audit_rows FROM public.audit_log;
   SELECT count(*) AS pending_cleanup FROM public.storage_cleanup_queue;
   SELECT id, status, paused_at, deleted_at, purge_after FROM public.orgs ORDER BY created_at DESC LIMIT 10;
   ```
7. **Smoke-test the restored app** against the staging database:
   - Sign in as an admin (`aal2`) and open `/app/[orgSlug]`, `/people`, and `/events`.
   - Confirm public event pages render uploaded logos and hero images cleanly.
   - Verify RLS blocks `anon` / `authenticated` writes directly against PostgREST.

---

## 3. Mandatory Pre-Resume Safety Checklist (Before Re-Enabling Outbound Mail)

> [!CAUTION]
> **DO NOT** re-enable `CRON_SECRET` / `/api/cron/reminders` or outbound broadcast sends immediately after restoring an older database snapshot. A backup taken before an unsubscribe, hard bounce, complaint, or workspace deletion would otherwise re-email suppressed addresses or deleted campaigns.

Complete **all 5 steps** with outbound email cron paused first:

1. **Replay post-backup Resend bounces & complaints:**
   Export bounce/complaint events from Resend since `$BACKUP_STAMP` and insert any missing addresses into `public.email_suppressions`.
2. **Replay post-backup opt-outs & DNC changes:**
   Inspect off-site `audit_log` / webhook logs for any `unsubscribe`, `broadcast_opt_out`, `reminders_opt_out`, or `do_not_contact` events after `$BACKUP_STAMP` and set those flags to `true` on matching `public.people` rows (strictly one-way — never clear).
3. **Replay post-backup workspace pauses & deletions:**
   Re-apply `transition_workspace_lifecycle` for any workspace paused, suspended, or soft-deleted after `$BACKUP_STAMP`, and cancel any stale pending rows in `email_outbox`, `broadcast_sends`, `reminder_log`, and `followup_log`.
4. **Reconcile `email_quota_reservations` & stale `call_queue_items` leases:**
   Ensure `email_quota_global` reflects current UTC day usage from Resend before releasing the broadcast pool, and release expired calling leases.
5. **Document drill completion:**
   Record date, operator, backup stamp, elapsed restore time, row counts, and any follow-ups in the operator log. Delete decrypted `.dump` files immediately after the drill completes (`rm -f restore-drill.dump`).

---

## 4. Drill Log Template

| Date (UTC) | Operator | Backup Stamp | Elapsed RTO | Orgs / People Verified | Opt-Out Replay Verified | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| _TBD (pre-beta)_ | _Operator_ | _YYYYMMDDTHHMMSSZ_ | _< 2h_ | _N / M_ | _Yes / N/A_ | _First staging drill_ |
