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
npm run db:seed-skills   # loads claim-evaluation, packet-review, and i130-expedite-build
npm run dev
```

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
4. Create a matter, add a client as a party, and run **claim-evaluation** or
   **packet-review** from the matter page. For **I-130 expedite build**, also
   fill in the optional case note (I-797C receipt details, the urgency, in
   your own words) — the rest comes from uploaded documents.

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

- Only 3 of the firm's 27 skills are wired up (`claim-evaluation`,
  `packet-review`, `i130-expedite-build`). The rest are in `skills-content/`
  as reference but not yet in the Skill Runner.
- The docx-generation pipeline and the live-verification tool
  (`fetch_uscis_page`) exist and are wired into `i130-expedite-build`, but
  they run inline in the same request/action rather than on a background
  queue — fine for one letter at a time, but there's no pg-boss worker yet
  for real concurrency or retry. See "Running I-130 expedite build locally"
  above for the local binary dependency this introduces.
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

Not yet set up. When you're ready to deploy: create a Fly app for the
Next.js server, and a second Fly app with Node + Python3 + LibreOffice +
poppler-utils (`pip install -r requirements.txt` on top of that image) for
the worker — that's where `i130-expedite-build`'s docx generation should
actually run in production, not inline in a web request. Set the same env
vars from `.env.local` as Fly secrets (`fly secrets set KEY=value`).
