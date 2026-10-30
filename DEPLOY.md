# Deploying the Immigration Practice Platform

Start here. This is the whole path from this code to a running app that
Claude and ChatGPT can connect to, in order. Each step links to the detailed
section of README.md or docs/ when you need more.

How the pieces fit:

- **GitHub** stores the code, checks every change (typecheck, lint, build),
  and deploys with one button. It does not run the app.
- **Fly.io** runs the app: two machines, the web app (pages and the
  connector at `/api/mcp`) and the worker (skill runs, uploads, the library).
- **Neon** (database), **Clerk** (sign-in and firms), **AWS S3** (files) and
  **Anthropic** (the model) are services the app uses.
- **Claude and ChatGPT** connect to the web app's `/api/mcp` address.

Use synthetic (fake) client data until the first deploy checklist is done
(README section 5). Nothing here has run against the real services yet.

---

## Step 1. Put the code on GitHub (private repository)

1. Create a **private** repository on github.com (New repository, Private,
   no README or .gitignore, they already exist here).
2. Push this project to it. With GitHub Desktop: File > Add local
   repository > the folder that holds this project, then Publish repository,
   and keep "Keep this code private" ticked. Or from a terminal:
   ```bash
   git remote add origin https://github.com/<you>/<repo>.git
   git push -u origin master
   ```
   Push named branches only, never `--all`, so a local scratch or backup
   branch never reaches GitHub by accident. GitHub Desktop's Publish also
   pushes only the current branch.
3. In the repository's Settings > Branches, make the main branch protected
   (require the CI check to pass) once the first push is in.

The repository must stay private: it holds the firm's skill texts and
house formats. No secrets are in the code or its history (checked before
the first push); real keys only ever go into Fly and GitHub secrets.

## Step 2. Create the service accounts

Details: README section 1.

| Service | What to create | You will need |
|---|---|---|
| Neon | A project, then the runtime database role (README "Database roles") | Pooled and direct connection strings for the runtime role, and the owner's connection string |
| Clerk | An application with Organizations on, and the roles `org:owner_admin`, `org:attorney`, `org:paralegal`, `org:read_only` | Publishable key, secret key (webhook secret comes in step 8) |
| AWS | An S3 bucket with versioning and default encryption, CORS for the web app's address, and an IAM user limited to that bucket | Region, access key id, secret key, bucket name |
| Anthropic | An API key at console.anthropic.com; apply for Zero Data Retention before real client data | API key |
| Fly.io | An account; install `flyctl` (already on this computer) and run `fly auth login` | |

Free library keys (docs/LIBRARY_SOURCES.md section 2): api.data.gov,
Congress.gov, and CourtListener (a nonprofit third party: decide first).

## Step 3. Create the two Fly apps

```bash
fly apps create <web-app-name>
fly apps create <worker-app-name>
```

Fly app names are global, so pick something unique. Put them into the
`app = "..."` line of `fly.toml` (web) and `fly.worker.toml` (worker),
replacing `REPLACE-WITH-...`, and commit.

## Step 4. Connect GitHub to Fly (for the Deploy button)

1. Create one deploy token that covers both apps:
   `fly tokens create org -x 8760h` (valid one year; create a new one when
   it expires). It can deploy every app in your Fly organization, so keep it
   only in GitHub's secrets.
2. In the GitHub repository: Settings > Secrets and variables > Actions.
   - **Secret** `FLY_API_TOKEN`: the token from step 1.
   - **Variable** `FLY_WEB_APP`: the web app name.
   - **Variable** `FLY_WORKER_APP`: the worker app name.
   - **Variable** `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`: Clerk's publishable
     key (it is public by design; the secret key never goes to GitHub).

## Step 5. Clerk settings for the Claude and ChatGPT connector

Details: docs/CONNECTORS.md section 3. In Clerk, OAuth applications:

1. Scopes tab: create the scope `practice:connector`.
2. Settings: turn on **Publish CIMD support**. Turn on **Publish DCR
   support** only for the first test connections (step 10), then off.
3. Default scopes for dynamic clients:
   `openid profile email user:org:read practice:connector`.
4. Keep Require PKCE on, the consent screen on, and JWT access tokens.

## Step 6. Set the app's secrets on Fly

Secrets live on Fly only. Details: README section 4, step 4.

Both apps:
```bash
fly secrets set -a <web-app-name>    DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
fly secrets set -a <worker-app-name> DATABASE_URL=... QUEUE_DATABASE_URL=... ANTHROPIC_API_KEY=... AWS_REGION=... AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... S3_DOCUMENTS_BUCKET=...
```

Worker only (migrations and the library):
```bash
fly secrets set -a <worker-app-name> MIGRATION_DATABASE_URL=... API_DATA_GOV_KEY=... CONGRESS_GOV_API_KEY=...
```
Add `COURTLISTENER_API_TOKEN=...` only if you decided to use CourtListener.

Web app only:
```bash
fly secrets set -a <web-app-name> CLERK_SECRET_KEY=... CLERK_WEBHOOK_SECRET=placeholder-until-step-8 CONNECTOR_PUBLIC_ORIGIN=https://<web-app-name>.fly.dev LIBRARY_IMPORT_ADMINS=<your Clerk user id>
```

The full list of settings, with what each does, is in `.env.example`.

## Step 7. Deploy

On GitHub: Actions > **Deploy to Fly.io** > Run workflow. It deploys the
worker first (which runs the database migrations), then the web app.

Or from this computer:
```bash
fly deploy -c fly.worker.toml
fly scale count 1 -a <worker-app-name>
fly deploy -c fly.toml --build-arg NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<publishable key>
```

Check the worker's deploy log for "Running release command" with the
migrations and the seeded skills.

## Step 8. Finish Clerk and sign in

1. In Clerk, add the webhook endpoint
   `https://<web-app-name>.fly.dev/api/webhooks/clerk`, subscribed to
   `organization.*` and `organizationMembership.*`.
2. Copy its signing secret:
   `fly secrets set -a <web-app-name> CLERK_WEBHOOK_SECRET=<real value>`.
3. Open the app, sign up, and create your firm's organization.

## Step 9. Set up the firm in the app

1. **Firm** page: letterhead, attorneys (bar and EOIR numbers), signatures.
2. **Practice profile**: fill it in and confirm it.
3. Invite staff with the right roles.
4. Run the first deploy checklists with fake data: README section 5 (app)
   and section 6 (library).

## Step 10. Connect Claude and ChatGPT

Details: docs/CONNECTORS.md sections 2 and 3.

1. On the **Firm** page, the owner copies the connector address
   (`https://<web-app-name>.fly.dev/api/mcp`), reads the notice, and turns
   on case work if the firm wants it.
2. **Claude:** Settings > Connectors > Add custom connector (Team and
   Enterprise owners: Organization settings > Connectors > Add > Custom).
   Paste the address, sign in, choose the firm, allow.
3. **ChatGPT:** Plugins > + > Add custom MCP server. Paste the address,
   choose OAuth, sign in, choose the firm, allow. (A workspace admin may need
   to allow custom servers first.)
4. The first time, only the library tools appear. That is expected: the
   Firm page now lists the app ids it saw under "Unrecognized clients".
   Put the Claude and ChatGPT ids into the allow list and restart:
   ```bash
   fly secrets set -a <web-app-name> CONNECTOR_ALLOWED_CLIENT_IDS=<claude id>,<chatgpt id>
   ```
5. Reconnect: the case tools now appear. Then turn **DCR off** in Clerk and
   confirm both still connect.

## Step 11. Keep deploying

All of the work is already on `master`, the only branch. From here on:
push a change, let CI pass, press Deploy.

Library upkeep: the 13 manual sources (Visa Bulletin monthly, country
reports yearly, and others) are imported on the Library page, schedule in
docs/LIBRARY_SOURCES.md.

## Your own domain, with Cloudflare in front

The app runs on Fly.io. Cloudflare holds the domain and sits in front of
the web app: DNS, HTTPS, DDoS protection and a firewall. Cloudflare's free
plan is enough for this. Do it before step 8 if you can, so Clerk, the
connector and the S3 CORS rule use the final address from the start.

1. In Cloudflare (Account home, "Add a domain"), add your domain and move
   its nameservers to the two Cloudflare names, at your registrar. Wait
   until Cloudflare shows the domain as active.
2. Choose the app's address, for example `app.<your-domain>`, and ask Fly
   for its certificate:
   ```bash
   fly certs add app.<your-domain> -a <web-app-name>
   ```
   Fly prints the DNS records to create. Create them in Cloudflare under
   DNS > Records: the `app` record pointing at the web app with the proxy
   ON (orange cloud), and the `_acme-challenge` record exactly as printed
   with the proxy OFF (DNS only). Then run
   `fly certs check app.<your-domain> -a <web-app-name>` until the
   certificate shows as issued.
3. Cloudflare > SSL/TLS > Overview: set the encryption mode to
   **Full (strict)**. With any weaker mode the app's HTTPS redirect loops.
4. Let Claude, ChatGPT and Clerk through. They call `/api/mcp`,
   `/.well-known/` and `/api/webhooks/clerk` from servers, not browsers,
   and a bot challenge breaks them. Cloudflare > Security > Security rules:
   add a custom rule with action **Skip** (skipping Bot Fight Mode and the
   managed challenges) for requests whose URI path starts with `/api/` or
   `/.well-known/`. Leave Bot Fight Mode off until that rule exists.
5. Tell the app it is behind Cloudflare, so its rate limits see the real
   client address instead of Cloudflare's:
   ```bash
   fly secrets set -a <web-app-name> TRUST_CF_CONNECTING_IP=true
   ```
   Set this only while every request reaches Fly through Cloudflare.
6. Use the final address everywhere: `CONNECTOR_PUBLIC_ORIGIN=https://app.<your-domain>`,
   Clerk's webhook endpoint and allowed origins, and the S3 CORS rule. The
   Firm page shows the connector address from `CONNECTOR_PUBLIC_ORIGIN`.
7. One limit to know: on the free and Pro plans Cloudflare drops any
   request it has held open for more than 100 seconds (error 524). The app
   queues long work, so pages answer quickly; the exception is the
   Library's manual import, which parses the uploaded file during the
   request. Import one file at a time.

---

## Where everything is

| File | What it covers |
|---|---|
| `DEPLOY.md` | This guide |
| `README.md` | Architecture, each feature, deployment details, first deploy checklists (sections 4 to 6) |
| `docs/CONNECTORS.md` | The Claude and ChatGPT connector: tools, setup, privacy, directory submission |
| `docs/LIBRARY.md` | How the library and its collectors work |
| `docs/LIBRARY_SOURCES.md` | Every library source: automatic, needs a key, manual, not collected |
| `docs/ADDING_A_SKILL.md` | How to add or change a skill |
| `.env.example` | Every setting, with comments |
| `fly.toml`, `fly.worker.toml` | The two Fly apps |
| `Dockerfile`, `Dockerfile.worker` | How each app is built |
| `.github/workflows/ci.yml` | Checks every push |
| `.github/workflows/deploy.yml` | The Deploy button |
