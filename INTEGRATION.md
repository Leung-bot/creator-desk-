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

Mail OAuth client credentials remain deployment settings; each mailbox owner must consent before real mail can be accessed or sent. See `GMAIL_SETUP.md` and `FEISHU_MAIL_SETUP.md`. The My API page accepts only YouTube, DeepSeek and Nox provider keys, not mail OAuth client secrets or mailbox passwords.

Gmail tokens, message payloads and system drafts are encrypted at rest. Each member can access only their own mailbox content, including administrators. Gmail data is stored separately from team-visible manual `crm_activities` and excluded from team exports. Mail synchronization matches existing creator emails and preserves cursor/idempotence; sent messages require human composition and a preview/confirmation. Opening the Site advances sync every two minutes; there is no closed-page background worker, real-time push or open tracking. Incoming replies are not automatically classified as cooperation. Incoming attachments up to 8MB can be downloaded; sending attachments or complex HTML is done in Gmail and synchronized afterward.

## Creator discovery

YouTube screening, Nox creator search/lookalikes/profile/audience requests and Nox Brief planning use the authenticated member's connections through `lib/integrations/runtime.mjs`. Nox planning resolves DeepSeek only; Nox data operations resolve Nox only. Production routes do not pass shared provider keys directly to the services.

`GET /api/integrations` returns the caller's masked metadata without contacting providers. PUT saves a verified candidate; DELETE disconnects; provider `/verify` rechecks a saved credential; `/deepseek/models` reads models for the submitted candidate. Mutations use the existing member identity, same-origin checks, strict schemas, optimistic versions and a persisted five-second member cooldown.

`crm_provider_connections` stores AES-GCM ciphertext under a separate `PROVIDER_CREDENTIALS_KEY`. AAD binds site, member, provider, connection ID and encryption key ID. The shared crypto primitive preserves historical mail ciphertext and mail-specific errors; integration errors are separate. Ordinary exports and backups exclude provider connection rows; reconnect after restore.

Live screening stores credential references and the selected model, never raw keys. Before each upstream HTTP request the resolver checks active membership, run ownership and current credential revisions. Rotation/disconnect stops future requests; an already-dispatched request cannot be recalled. Admins may inspect/pause other members' runs but cannot execute their paid steps. Idempotent creation retains its original binding.

Only the admin matching `INITIAL_ADMIN_EMAIL` may use old environment presets. Other admins/members never fall back. An explicit disconnect blocks even the original owner's preset fallback. Personal YouTube keys do not inherit `YOUTUBE_EVALUATOR_ANALYTICS_APPROVED`; real evaluator access remains disabled for personal connections in this version. CRM is still shared team data, not a multi-tenant service. See [personal setup](docs/personal-api-connections.md).

## Storage and deployment

The `.openai/hosting.json` D1 binding is `DB`; schema and schema-only migrations are tracked under `db/` and `drizzle/`. Sites provisions the database and applies migrations when publishing. Local and hosted databases are separate. Backups can be exported by an administrator; this version does not implement scheduled backups or backup restore UI.

Development sign-in uses the starter's local mock user `seedy@sites.test`; to test locally, add that user to the local database only, never to production implicitly. Production identity is supplied by Sites, not client request body.

## Verification

Run `npm run test:offline` for the full suite, including encrypted credentials, member isolation, revoke/replace races, task bindings and the existing CRM/mail regressions. The network guard fails the suite on any unmocked external fetch; in-memory databases apply all migrations through `0006`. `npm run preview:api` serves the real frontend and handlers on loopback with synthetic identity and provider checks. It accepts only demo-prefixed keys and discards its DB on exit. This is not real sign-in or live-provider verification. Run typecheck and build separately; no deploy is part of these commands.
