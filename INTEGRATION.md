# CreatorDesk team CRM

## Current scope

- Shared D1 records: members, creators, projects, creator/project relationships, manual communication activities, audit events.
- Sites sign-in supplies identity. The current Site owner email is the initial administrator; no anonymous access or public self-enrollment.
- Approved members sign in with individual accounts. Site audience access and application membership are separate gates. The Site remains owner-private until its owner explicitly changes sharing.
- Admins manage members and all records, export and delete. Members read team records and edit their own assigned records. Viewers read only. Manual communication content is team-visible; no private-mail permission model is implied.
- Each creator has a single shared profile and independent per-project status, quote, owner and followup date.
- Do-not-contact clears followups and prevents new outbound manual records; only admins may unblock with a reason. It does not control mail sent outside this application.
- Stale writes are rejected with version checks. Import deduplicates across the team by normalized account, profile URL and email. Shared emails should be reviewed as one existing profile for this first version.
- CSV import (UTF-8, <=1000 rows per file / 100 per request); filtered CSV export and admin JSON backup export. CSV export neutralizes spreadsheet formulas. Legacy browser profiles can be explicitly imported; seeded example records are excluded. Legacy projects/messages are not automatically migrated.
- Communication entries are append-only manual records with happened-at and created-at times. Entering a project reply marks pending review, without assuming interest or cooperation.

## Mail integration boundary

Feishu mail is NOT connected. There is no real email sending, receiving, open tracking or background synchronization. The settings page explains connection prerequisites. Do not enter API credentials into the UI.

`crm_activities.source` and `external_id` reserve a provider-neutral, unique message identity for later authorized synchronization. Future work must add encrypted server-side mailbox authorization, per-mailbox content permissions, synchronization cursors and retry/deduplication, and validate actual Feishu API support. Email is written by humans.

## Creator discovery

Nox search is paused: its API returns HTTP 410 and no upstream request. Prior adapter source is retained for potential future work, but is not loaded by the new UI.

## Storage and deployment

The `.openai/hosting.json` D1 binding is `DB`; schema and schema-only migrations are tracked under `db/` and `drizzle/`. Sites provisions the database and applies migrations when publishing. Local and hosted databases are separate. Backups can be exported by an administrator; this version does not implement scheduled backups or backup restore UI.

Development sign-in uses the starter's local mock user `seedy@sites.test`; to test locally, add that user to the local database only, never to production implicitly. Production identity is supplied by Sites, not client request body.

## Verification

Run `node --test tests/crm.test.mjs` for permissions, deduplication, independent project records, optimistic writes, no-contact restrictions, export/deletion and CSV import behavior. Run `npm run db:generate` after schema changes, inspect generated migration, and build through the Sites helper.
