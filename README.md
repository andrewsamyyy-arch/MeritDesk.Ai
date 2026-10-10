# Immigration Practice Platform

Multi-tenant SaaS for immigration case review and packet building, built on top of
the firm's Claude Skills (see `skills-content/`). See `.claude/plans/` (in the
session that built this) for the original architecture plan — this README is
the practical "how do I actually run this" companion.

I (Claude) can write and test the code, but I can't create accounts, agree to
terms, or enter payment details on your behalf — those steps below are yours.

## 1. Create the external accounts

You'll need four things before this app can run for real. Free/starter tiers
are enough to develop against; costs only show up as you get real usage.

### Neon (Postgres database)

1. Create an account at neon.tech and a new project.
2. Copy the **pooled** connection string (Dashboard → Connection Details →
   "Pooled connection").
3. Paste it into `.env.local` as `DATABASE_URL`.

### Clerk (authentication + multi-tenant organizations)

1. Create an app at dashboard.clerk.com.
2. Enable **Organizations** (Configure → Organizations).
3. Add custom roles under Organizations → Roles — create exactly these four,
   matching what `src/app/api/webhooks/clerk/route.ts` expects:
   - `org:owner_admin`
   - `org:attorney`
   - `org:paralegal`
   - `org:read_only`
4. Copy the publishable key and secret key into `.env.local` as
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY`.
5. Once you have a public URL for the app (even a temporary tunnel while
   developing), add a webhook endpoint at `<your-domain>/api/webhooks/clerk`,
   subscribed to `organization.*` and `organizationMembership.*` events. Copy
   the signing secret into `.env.local` as `CLERK_WEBHOOK_SECRET`. Without
   this webhook, signing up and creating an organization in Clerk will not
   create a matching `Tenant`/`Membership` row in the database, and the app
   will tell you so on first load.

### AWS (S3 document storage)

1. Create an S3 bucket (private, block all public access, versioning on).
2. Create an IAM user (or role) with `s3:PutObject`, `s3:GetObject` scoped to
   that bucket, and its access key pair.
3. Fill in `.env.local`: `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`, `S3_DOCUMENTS_BUCKET`.

### Anthropic (the Skill Runner)

1. Create a key at console.anthropic.com — use the **Claude API**, not a
   claude.ai consumer login.
2. **Before any real client PII flows through**, apply for **Zero Data
   Retention** given how sensitive this data is (asylum narratives, medical
   and criminal history, A-numbers). Talk to Anthropic sales/support about
   this — it's an account-level setting, not something in this codebase.
3. Put the key in `.env.local` as `ANTHROPIC_API_KEY`.

Copy `.env.example` to `.env.local` and fill in all of the above.

## 2. First-time local setup

```bash
npm install
npm run db:migrate       # creates tables + row-level security policies
npm run db:seed-skills   # loads claim-evaluation, packet-review, i130-expedite-build,
                         # aos-packet-review, and vawa-packet-review
npm run dev
```

In a **second terminal**, start the skill-run worker:

```bash
npm run worker
```

Skill runs execute in this worker process, not in the Next.js request — `npm
run dev` alone will only ever leave runs sitting in `queued`. See "Skill runs
now go through a background queue" below.

Then:

1. Open http://localhost:3000, sign up, and create your firm's organization
   in Clerk when prompted.
2. The Clerk webhook (see above) needs to actually reach your machine for
   the tenant to get created — while developing locally without a public
   URL, use a tunnel (e.g. `ngrok http 3000`) and point the Clerk webhook at
   the tunnel's URL instead of localhost.
3. Go to **Practice Profile** and run through the setup — every skill run
   reads this profile first, so nothing meaningful will work until it's
   filled in.
4. Create a matter, add a client as a party, and run **claim-evaluation**,
   **packet-review**, **AOS packet review**, or **VAWA packet review** from
   the matter page. For **I-130 expedite build**, also fill in the optional
   case note (I-797C receipt details, the urgency, in your own words) — the
   rest comes from uploaded documents.

### Skill runs now go through a background queue

Triggering a skill run inserts a `queued` row and returns immediately; the
`npm run worker` process (`src/worker.ts`, using `pg-boss` against
`QUEUE_DATABASE_URL`) picks it up, runs the same agentic loop that used to
run inline, and updates the row to `running` then `completed`/`failed`. The
matter page polls for status while any run is `queued`/`running`, so no
manual refresh is needed. A run that fails is not automatically retried
(these loops can have side effects like a live fetch or a generated
document, so blind retry isn't safe) — re-trigger it from the UI to start a
fresh row.

### Running I-130 expedite build locally

This skill shells out to `python3`, `soffice` (LibreOffice headless), and
`pdftoppm` (poppler-utils) — see `src/services/docx-generator/generate.ts`.
**None of these are installed by default on Windows dev machines and this
wasn't set up as part of the build.** Without them, triggering
`i130-expedite-build` will fail with a clear "binary not found" error at the
`generate_docx` step (everything before that — the live USCIS verification
fetches — still works, since those only need network access). To actually
test the docx pipeline locally, either:

- Install Python 3 + `pip install -r requirements.txt` + LibreOffice +
  poppler-utils directly, or
- Run it inside a Linux container/WSL that has all three, or
- Wait until this deploys to the Fly.io worker (see below), which bundles
  them by design.

## 3. What's deliberately not built yet

Per the architecture plan, this is a first slice, not the full product:

- Only 5 of the firm's 27 skills are wired up (`claim-evaluation`,
  `packet-review`, `i130-expedite-build`, `aos-packet-review`,
  `vawa-packet-review`). The rest are in `skills-content/` as reference but
  not yet in the Skill Runner.
- Skill runs now execute in the `npm run worker` process via pg-boss (see
  above) instead of inline in the request, so there's real concurrency
  across runs. There's no retry on failure by design (see above), and no
  dead-letter/alerting UI yet if a run gets stuck — a crashed worker mid-run
  leaves the row in `running` rather than `failed`. The worker still needs
  `python3`/`soffice`/`pdftoppm` on `PATH` to actually execute
  `i130-expedite-build`'s docx generation — see "Running I-130 expedite
  build locally" above for the same local binary dependency, now living in
  the worker process instead of the web process.
- No self-serve signup/billing — tenants are onboarded by hand (create their
  Clerk organization, they sign up, done).
- No automated form/law-change monitoring job yet — re-run `customize` /
  `cold-start-interview`-equivalent practice-profile edits by hand for now.
  (`i130-expedite-build` does its own per-run live verification against
  uscis.gov, which is a different, narrower thing — see the plan's "Staying
  Current" section.)
- Malware scanning on document upload is a placeholder (`malwareScanStatus`
  stays `pending`) — there's no ClamAV step wired in yet, so don't treat an
  uploaded file as scanned. Server-generated documents (e.g. the expedite
  letter) are marked `clean` directly since the app produced them itself.

## 4. Deployment (Fly.io)

**This is a staging/test deploy path — use synthetic data only.** Real
client PII (asylum narratives, medical/criminal history, A-numbers) should
not go through this until the security baseline in the architecture plan is
actually done: Anthropic Zero Data Retention applied for, real malware
scanning wired in (today it's a placeholder — see above), a verified
backup/restore drill, and a written incident-response procedure.

Two Fly apps, same org: `Dockerfile` (the Next.js server) and
`Dockerfile.worker` (Node + Python3 + LibreOffice + poppler-utils — this is
also the first environment where `i130-expedite-build`'s docx generation can
actually run; those binaries were never available on a local Windows dev
machine).

1. Create a Fly.io account and install `flyctl`, then `fly auth login`.
2. Do "1. Create the external accounts" above for Neon, Clerk, AWS, and
   Anthropic if you haven't already — you're about to hand their values to
   Fly as secrets.
3. `fly apps create <a-unique-web-app-name>` and
   `fly apps create <a-unique-worker-app-name>` (Fly app names are global,
   so pick something unlikely to collide). Put each into the `app = "..."`
   line of `fly.toml` and `fly.worker.toml` respectively, replacing the
   `REPLACE-WITH-...` placeholder.
4. Set secrets on **both** apps — `DATABASE_URL`, `QUEUE_DATABASE_URL`,
   `ANTHROPIC_API_KEY`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
   `AWS_SECRET_ACCESS_KEY`, `S3_DOCUMENTS_BUCKET` — both the web app
   (enqueues skill runs) and the worker (executes them, uploads generated
   documents) need all of these:
   ```bash
   fly secrets set -a <web-app-name>    DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
   fly secrets set -a <worker-app-name> DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
   ```
   Then, web app only:
   ```bash
   fly secrets set -a <web-app-name> CLERK_SECRET_KEY=... CLERK_WEBHOOK_SECRET=placeholder-until-step-7
   ```
5. Deploy both:
   ```bash
   fly deploy -c fly.toml --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<your real publishable key>
   fly deploy -c fly.worker.toml
   fly scale count 1 -a <worker-app-name>
   ```
   (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` must be the real key at build time —
   Next.js inlines `NEXT_PUBLIC_*` vars into the client bundle. It's meant to
   be public, unlike the secret keys above, which are only ever set as Fly
   secrets and never passed as a build arg.)
6. From your own machine, with `.env.local`'s `DATABASE_URL` pointed at the
   same real Neon database: `npm run db:migrate` then `npm run db:seed-skills`.
7. Note the web app's URL (`https://<web-app-name>.fly.dev`). Back in the
   Clerk dashboard, add the webhook endpoint at
   `https://<web-app-name>.fly.dev/api/webhooks/clerk`, subscribed to
   `organization.*` and `organizationMembership.*`. Copy the real signing
   secret and `fly secrets set CLERK_WEBHOOK_SECRET=<real value> -a <web-app-name>`.
8. Open the app, sign up, create your firm's organization. If the tenant
   doesn't get created, the app's first-load message will say so — that
   means the webhook from step 7 isn't reaching it yet.

Then run through "2. First-time local setup" step 3-4 against the deployed
app (Practice Profile, a synthetic test matter, a skill run) to confirm
everything works end to end, including `i130-expedite-build`'s docx
generation this time.
