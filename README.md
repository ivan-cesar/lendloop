# LendLoop

Borrow what you need. Lend what you don’t.

A small tool-lending board for a neighborhood. Next.js (App Router) for the interface, Clerk for sign-in, Convex for data and rules, n8n for notifications and reminders.

## Run it locally

You need Node 22, Docker, and free Clerk and Convex accounts.

1. **Install**

   ```sh
   npm install
   cp .env.example .env.local   # keep only the Next.js block
   ```

2. **Clerk.** Create an application, then activate its Convex integration (this creates the `convex` JWT template). Put the two API keys in `.env.local`.

3. **Convex.** Start it and leave it running:

   ```sh
   npm run dev:convex
   ```

   It writes `NEXT_PUBLIC_CONVEX_URL` to `.env.local` and waits for the Clerk issuer. In a second terminal:

   ```sh
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://YOUR-APP.clerk.accounts.dev
   npx convex env set CONVEX_TO_N8N_SECRET "$(openssl rand -hex 32)"
   npx convex env set N8N_TO_CONVEX_SECRET "$(openssl rand -hex 32)"
   ```

4. **n8n.** Create `.env.n8n` with `CONVEX_SITE_URL` (it ends in `.convex.site`), the same two secrets (`npx convex env list` shows them) and `N8N_ENCRYPTION_KEY`. Then:

   ```sh
   set -a; . ./.env.n8n; set +a
   npm run n8n:render
   docker compose --env-file .env.n8n up -d
   docker compose exec n8n n8n import:credentials --input=/import/credentials.json
   docker compose exec n8n n8n import:workflow --separate --input=/import/workflows
   docker compose exec n8n n8n update:workflow --id=lendloopRequest1 --active=true
   docker compose exec n8n n8n update:workflow --id=lendloopOverdue1 --active=true
   docker compose restart n8n
   rm n8n/.local/credentials.json
   ```

   The error workflow has no trigger of its own, so it stays inactive. n8n still calls it.

5. **Let Convex reach n8n.** Convex runs in the cloud, so your local n8n needs a public address, for example `cloudflared tunnel --url http://localhost:5678`. The tunnel also exposes the n8n login page: set a strong owner password first, and close it when you are done.

   ```sh
   npx convex env set N8N_WEBHOOK_URL https://YOUR-TUNNEL/webhook/lendloop-loan-event
   ```

6. **Start the app** with `npm run dev`, then sign in once. To become admin, copy your id from the `users` table in the Convex dashboard and run:

   ```sh
   npx convex run users:setRole '{"userId":"YOUR_ID","role":"admin"}'
   ```

`npm test` runs the backend tests and `npm run typecheck` checks the types. Neither needs an account.

## Environment variables

| Name | Where | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` | Convex API address |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | `.env.local` | Clerk |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex | Which Clerk instance to trust |
| `N8N_WEBHOOK_URL` | Convex | Where loan events are sent |
| `CONVEX_TO_N8N_SECRET` | Convex, n8n credential | Signs loan events |
| `N8N_TO_CONVEX_SECRET` | Convex, n8n credential | Signs calls back to Convex |
| `CONVEX_SITE_URL` | `.env.n8n` | Filled into the workflows by `n8n:render` |
| `N8N_ENCRYPTION_KEY` | `.env.n8n` | Encrypts n8n's stored credentials |

## Architecture

```
Browser ── Clerk session ──> Convex functions ──> tables
                                  │  same transaction
                                  v
                           automationEvents (outbox)
                                  │ signed webhook, retried
                                  v
                                 n8n ── signed claim / complete / error ──> Convex HTTP endpoints
                                  ^
                                  └ daily schedule: fetch overdue loans
```

- `convex/tools.ts`, `loans.ts`, `users.ts`: everything a person can do, with the access checks.
- `convex/automation.ts`: outbox, retries, claims and the admin problem list.
- `convex/http.ts`, `jwt.ts`: the signed endpoints for n8n.
- `n8n/workflows/`: the three exported workflows. They hold credential names, never values.

### How a notification travels

1. Changing a loan and writing its outbox row happen in one transaction, so a change never loses its notification.
2. Convex posts to n8n. If n8n does not accept, Convex retries after 10 s, 1 min, 5 min and 30 min, then marks the event as failed.
3. n8n **claims** the event before sending. Only one run can hold a claim, for 15 minutes. A run that lost the answer can safely ask again.
4. n8n sends, then marks the event as **sent**. Repeating this call changes nothing.
5. A cron looks for events that were accepted but never finished, and sends them again.

Overdue reminders use the same claim and complete steps. Their key is `overdue:<loan>:<day>`, which allows one reminder per loan per day. If a run fails, the next daily run covers the loan again. A tool returned between the fetch and the claim gets no reminder.

One gap remains: if n8n crashes after sending but before recording it, the message may go out twice. Closing it needs a mail provider that accepts an idempotency key.

### When something fails

Every n8n HTTP step retries four times. A run that still fails triggers the error workflow, which reports it to Convex. Admins see failed runs and undelivered events under **Admin**. If Convex itself is down, the failure stays visible in n8n's execution list.

## Security decisions

- **Access control is in Convex.** Each function loads the user from the verified Clerk token. The interface only hides buttons. The Next.js proxy is a redirect, not a guard.
- **Nobody can promote themselves.** `setRole` is an internal function that needs deployment access.
- **Signatures.** Both directions use HS256 (HMAC-SHA256) tokens. The data is inside the signed claims, so it cannot be changed. Tokens last five minutes and name the endpoint they are for. n8n supports this format natively, so no workflow contains crypto code or reads environment variables.
- **One secret per direction.** Leaking one does not let an attacker forge the other.
- **Replays** inside the five minutes are harmless, because claims and completions are idempotent.
- **Loan ids cannot be probed.** A loan that is not yours and one that does not exist give the same error.
- **n8n listens on localhost** and its workflows cannot read environment variables.

## Data minimization

- Visitors get tool names and categories. The query returns nothing else.
- LendLoop stores a first name and Clerk's token identifier. It does not store email addresses.
- n8n receives a first name, a tool name, dates and a status. No email, no user id.
- n8n deletes its run history after seven days.

## Choices worth knowing

- The lender marks a loan as returned, because they are the one who has the tool back.
- An overdue tool stays unavailable until it is returned.
- Dates are whole days in UTC. A loan lasts 30 days at most.
- Owners cannot delete a tool while it is lent out. Admins can take the listing down, and the loan stays trackable.
- Notifications are mocked: the message is written to the n8n run.

## What I would change for production

- **Real messages.** Replace the mock step with an email provider. Add the recipient's address to that single payload, looked up from Clerk at send time.
- **Hosting.** Run n8n on PostgreSQL behind HTTPS, with only the webhook path public.
- **Alerts.** Send failed runs to an on-call channel, plus a heartbeat that notices when the daily job did not run.
- **Abuse.** Rate-limit listings and requests per user.
- **Privacy.** Handle Clerk's `user.deleted` webhook to erase accounts, and set a retention period for finished loans.
- **Audit.** Keep an append-only log of admin actions.
- **Scale.** Paginate the lists, which stop at 100 to 200 rows today. Process overdue loans in batches beyond 500.
- **Secrets.** Accept two secrets during a rotation, so none of it needs downtime.
- **Tests.** Add browser tests against a preview deployment, and run everything in CI.
