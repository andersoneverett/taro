# Privacy, Security & Data Ownership

Your campaign owns the supporter relationships and records stored in your Taro workspace.

## Strict workspace isolation

Every record is scoped to its workspace in the database. Taro never sells, rents, or shares supporter lists across campaigns.

## Volunteer privacy

- Volunteers never need an account to RSVP for an event.
- Private street addresses and virtual join links stay hidden on public pages and are shared only after RSVP.
- Uploaded logos and event hero images are re-encoded server-side with EXIF and GPS metadata removed.
- Public event pages use static map links instead of embedding third-party map tiles, avoiding unnecessary IP sharing.

## Exports, pause & deletion

Workspace admins can:

- **Export** a complete JSON snapshot of workspace records (excluding secret token hashes) from **Settings → General**.
- **Pause** a workspace at any time to close public RSVPs and cancel queued mail without losing history.
- **Delete** a workspace with exact handle confirmation. Deleted workspaces stay read-only for 30 days before permanent purge, and handles are never recycled. Unsubscribe and RSVP-cancel links continue working during the retention window.

## Volunteer portal (`/me`)

Volunteers who want to view or reschedule shifts can visit `/me` anytime for a passwordless email link. If a volunteer helps more than one campaign, each campaign portal stays completely separate.
