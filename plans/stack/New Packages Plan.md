# New Packages — Overview

Status: not started

Four packages close the infrastructure gaps that keep delightstack from being a
complete product-building stack. Each has its own self-contained design spec:

1. [Email Package Plan](<Email Package Plan.md>) — `@delightstack/email`:
   Cloudflare Email Sending default driver (+ Resend/SendGrid), Svelte-component
   templates, dev preview route, auth email hooks + default templates.
2. [Jobs Package Plan](<Jobs Package Plan.md>) — `@delightstack/jobs`:
   DO-alarm engine (SQLite job table + alarm chain), typed `enqueue` via
   `defineJobs`, cron, retries/dead-letter.
3. [Logging Package Plan](<Logging Package Plan.md>) — `@delightstack/logging`:
   structured JSON logger + sinks (console, Sentry via plain fetch), request
   handle with request ids, then `logger?` threaded through package configs.
4. [Create Delightstack CLI Plan](<Create Delightstack CLI Plan.md>) —
   `create-delightstack`: marker-stripped valid-project template, interactive +
   headless flags, anti-drift CI.

Added 2026-12-16, from the repo review:

5. [App Wiring Plan](<App Wiring Plan.md>): typed Durable Object stubs, org
   routing, a safe `handleError` and the handle order. Recommended as additions to
   auth and utilities rather than a new package.
6. [Support Desk Package Plan](<Support Desk Package Plan.md>) —
   `@delightstack/support`: merges the support systems that aquillity and
   markable run as two drifting copies.
7. [Zip and CSV Helpers Plan](<Zip and CSV Helpers Plan.md>): one streaming zip
   writer and reader and one CSV parser and writer in utilities, replacing four
   zip writers and two CSV parsers in the apps.

The email, jobs and logging specs each have a 2026-12-16 status check listing
what changed in the apps since June and the decisions to revisit.

**Build order: email → jobs → logging → CLI.** Auth needs email today; jobs
wants email for alerts; logging threads through everything; the CLI scaffolds
the finished shape last. Each is independently releasable (changesets `linked`).
App wiring goes before the CLI, so the template has less to generate. Support
wants email first (open question 2 in its plan).

Decisions were locked 2026-06-11 (see each spec's "Decisions" section).
