# CreatorDesk review fixes implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development for isolated implementation and review. Track each regression through a failing test, a focused fix, and passing verification.

**Goal:** Fix the eight reviewed defects and restore the existing type and lint checks.

**Architecture:** Keep the current Gmail adapter, D1 services and browser modules. Fix each defect at its existing boundary; no database migration or deployment is needed. The user's request to fix the review findings authorizes the repair directions already described in the review.

**Tech Stack:** JavaScript modules, TypeScript, Node test runner, SQLite-backed D1 adapter, Cloudflare Workers, browser DOM.

**Workspace:** Use the current checkout: it contains the complete project but has no initial Git commit. Original affected sources are preserved at `/private/tmp/creatordesk-before-fixes-20261031` for change review. Do not create commits or alter unrelated projects.

## Task 1: Gmail request compatibility, token errors and MIME bodies

Files: `lib/gmail.mjs`, `tests/gmail.test.mjs`.

- [x] Add regression tests that require `manual` redirect mode for token, API and revocation requests and reject redirects without another credentialed request. Run `node --test tests/gmail.test.mjs` and observe the unsupported-mode assertions fail.
- [x] Set `redirect: 'manual'` on all three provider request paths. Reject 3xx responses; keep uncertain-send protection for errors occurring after a send request.
- [x] Test 503 and 429 token responses as retryable errors and `invalid_grant` as reauthorization. Classify those errors separately; never persist reauthorization merely because of a temporary upstream failure.
- [x] Test a `text/plain` or `text/html` MIME part with only `attachmentId`. In `Gmail.message`, resolve bounded external text parts through the existing authenticated attachment endpoint before parsing. Preserve the existing charset handling and HTML-to-text conversion; leave named file attachments for explicit user download. Mark oversized/unavailable body content visibly incomplete rather than silently empty, and preserve retries for transient errors.
- [x] Run provider and existing mail tests. Review request origins, response limits and partial-content handling.

## Task 2: Sending permissions and isolated sync failures

Files: `lib/mail.mjs`, `tests/mail.test.mjs`.

- [x] Add a test transferring creator or project-link ownership while token refresh is pending. Expect a blocked send, no provider delivery and an unchanged editable draft. Observe it fail before implementation.
- [x] Include the current member role and current creator/project-link ownership in the conditional SQL that claims a draft for sending. Check ownership in the same statement as the DNC, mailbox and version guards.
- [x] Add an oversized-message regression with a normal message on the same page and a following page. Expect normal messages saved and the cursor advanced. Keep transient provider failures retryable without skipping their page.
- [x] Isolate permanent per-message failures (bounded 413 and missing-message 404) with an explicit skipped-message count. Propagate auth, rate-limit and transient errors. Do not log message content or credentials. Keep idempotent inserts and the existing sync lock.
- [x] Add an integration regression proving token 503 leaves the mailbox connected and a later sync can recover. Run `node --test tests/mail.test.mjs`.

## Task 3: Browser filtering, import recovery and mail history

Files: `public/crm.js`, `public/crm-mail.mjs`, `tests/frontend.test.mjs`.

- [x] Exercise the current browser functions through a minimal DOM/fetch harness. Add failing tests for project A pending/project B completed being excluded from A+completed, and for normal no-project/status-only/blocked filtering.
- [x] Match the project and cooperation-state predicates against the same creator-project relationship. Preserve creator-wide blocked and owner filters.
- [x] Add a failing 205-row import test with invalid original rows 10 and 101 and a temporary failure in batch 2. Resume remaining rows; retain the complete results with original row numbers. Final results must contain 203 created, 2 invalid and 205 total rows.
- [x] Retain cumulative import results and original offsets across retries, resetting them only when selecting a new file/import session. Keep prior committed batches out of the retry payload.
- [x] Add a failing creator-history test with 51 or more emails and a failed later-page retry. Preserve a per-creator pagination cursor and add a load-earlier control that appends, deduplicates and can retry. Refreshing the initial page replaces stale history instead of mixing creators.
- [x] Run `node --test tests/frontend.test.mjs` and the existing CSV tests.

## Task 4: Type contract, lint and integrated verification

Files: `lib/mail-http.mjs`, `app/api/mail/[operation]/route.ts`, unused browser callback variables.

- [x] Confirm the existing `tsc` and lint failures. Declare the injectable Gmail provider optional with its real default, and use explicit runtime binding types instead of `any`.
- [x] Remove only existing unused variables implicated by lint; do not change dormant discovery behavior.
- [x] Complete the final browser/integration quality review. Provider, service and browser specification and quality reviews are approved; final integration review is approved.
- [x] Run `node --test tests/*.test.mjs`, `./node_modules/.bin/tsc --noEmit --incremental false`, `npm run lint` and `npm run build` from `creator-desk`. Run the unchanged feedback-ops tests once as a workspace check.
- [x] Compare authored changes with the saved source snapshot. Report actual verification results and the remaining need for a real mailbox authorization test; do not deploy or access a real Gmail account.

## Verification record

- CreatorDesk: 82 tests passed (47 added regression cases).
- Feedback Ops: 6 tests passed, unchanged.
- TypeScript check: exit 0.
- Full ESLint check: exit 0, no warnings.
- Production build: exit 0.
- Review follow-ups resolved: preserve unknown-send protection on provider redirects and response cleanup errors; use one 15-second deadline for a message and all external text parts.
- All provider responses in tests are simulated; real Gmail authorization, sending and deployment were not performed.
