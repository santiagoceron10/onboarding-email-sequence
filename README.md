# Post-Payment Onboarding Email Sequence

A small, durable web service that turns a successful Stripe payment into a timed
two-email onboarding sequence:

```
Stripe → POST /webhook/stripe → verify sig → enqueue jobs
        job: t+1min  → Email 1 (thank-you)
        job: t+4min  → Email 2 (next steps + Calendly link)
```

- **Idempotent** — a retried/duplicated webhook never double-sends (deterministic BullMQ job ids).
- **Durable** — delays are BullMQ + Redis delayed jobs, so they survive a process restart (no `setTimeout`).
- **Fast ack** — the webhook responds `200` in milliseconds; all sending happens in the background worker.

Stripe's own payment receipt (enabled in the Stripe dashboard) is out of scope here.

## Stack

- Node.js 20+ · Express · `stripe` · `nodemailer` (SMTP) · BullMQ + `ioredis` · Handlebars · dotenv

## Setup

```bash
npm install
cp .env.example .env   # then fill in real values
```

Fill in `.env` (see `.env.example` for the full list). Key choices:

- `STRIPE_EVENT_TYPE` — pick the event matching how you collect payment:
  `checkout.session.completed` (Checkout, default), `invoice.paid` (hosted invoices),
  or `charge.succeeded` (direct charges).
- `DELAY_EMAIL_1_MS` / `DELAY_EMAIL_2_MS` — delays from payment (defaults 1 min / 4 min).

## Run

You need Redis running and reachable at `REDIS_URL`:

```bash
docker run -p 6379:6379 redis        # or a local/managed Redis
npm start                            # web server + worker in one process
```

To scale, run the worker separately:

```bash
npm start          # process 1: web server (still starts a worker too)
npm run worker     # process 2: additional standalone worker
```

On boot the app verifies the SMTP transport and logs the result.

## Local testing with the Stripe CLI

```bash
stripe login
stripe listen --forward-to localhost:3000/webhook/stripe
# copy the printed whsec_... into STRIPE_WEBHOOK_SECRET, then restart the app
stripe trigger checkout.session.completed
```

Tips:
- For fast iteration, temporarily set `DELAY_EMAIL_1_MS`/`DELAY_EMAIL_2_MS` to a few seconds.
- Fire the same event twice and confirm only **one** pair of emails goes out (idempotency).

## How it meets the acceptance criteria

| Requirement | Where |
| --- | --- |
| Signature verified; bad sig → 400 | `src/index.js` (`constructEvent`) |
| Only the chosen event triggers; others 200 no-op | `src/index.js` (`config.stripe.eventType` guard) |
| Webhook responds <10s; sending in background | enqueue then `200`; worker sends |
| Email 1 ~1 min, Email 2 ~4 min after payment | `DELAY_EMAIL_*_MS` job delays in `src/queue.js` |
| First name merges; graceful fallback | `firstNameFrom()` in `src/templates.js` |
| Calendly link renders as a real anchor | `src/emails/nextsteps.hbs` |
| Duplicate webhook → no duplicate emails | deterministic `jobId`s in `src/queue.js` |
| Delayed jobs survive restart | BullMQ + Redis (not `setTimeout`) |
| SMTP failure retries w/ backoff; permanent failure logged | `attempts`/`backoff` in `src/queue.js`, `worker.failed` handler |

## File layout

```
src/
  index.js       Express app + Stripe webhook route
  worker.js      BullMQ worker (job -> mailer)
  queue.js       BullMQ queue, delayed jobs, idempotent enqueue
  mailer.js      nodemailer transport + send helpers
  templates.js   subject/body builders + first-name derivation
  config.js      validated env config
  logger.js      structured JSON logging
  emails/
    thankyou.hbs
    nextsteps.hbs
```

## Deployment notes

- Host anywhere that runs Node and reaches Redis (Railway, Render, Fly.io, a VPS).
  Redis must be **persistent**, not ephemeral.
- Register the production webhook (Stripe dashboard → Developers → Webhooks → Add endpoint)
  and copy that endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`.
- Keep both the web process and a worker alive (same process is fine at low volume).
- Deliverability: send from a domain with SPF, DKIM, and DMARC configured (or complete
  your provider's domain authentication) so mail doesn't land in spam.
- Every send is logged as structured JSON with its dedupe key and outcome for auditing.
```
