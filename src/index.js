import express from 'express';
import Stripe from 'stripe';
import { config } from './config.js';
import { logger } from './logger.js';
import { enqueueOnboarding } from './queue.js';
import { verifyTransport } from './mailer.js';
import { startWorker } from './worker.js';

const stripe = new Stripe(config.stripe.secretKey);
const app = express();

/**
 * Extract { name, email, dedupeKey } from a Stripe event object.
 * Field paths differ per event type — see the Stripe API for each payload.
 */
function extractCustomer(event) {
  const obj = event.data.object;

  switch (event.type) {
    case 'checkout.session.completed':
      return {
        name: obj.customer_details?.name ?? null,
        email: obj.customer_details?.email ?? null,
        dedupeKey: obj.id, // session id
      };
    case 'invoice.paid':
      return {
        name: obj.customer_name ?? null,
        email: obj.customer_email ?? null,
        dedupeKey: obj.id, // invoice id
      };
    case 'charge.succeeded':
      return {
        name: obj.billing_details?.name ?? null,
        email: obj.billing_details?.email ?? obj.receipt_email ?? null,
        dedupeKey: obj.id, // charge id
      };
    default:
      return { name: null, email: null, dedupeKey: event.id };
  }
}

/**
 * Stripe webhook. MUST receive the raw body for signature verification, so
 * express.raw is mounted on THIS route only — before any global json parser.
 */
app.post(
  '/webhook/stripe',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const sig = req.headers['stripe-signature'];
    let event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        config.stripe.webhookSecret
      );
    } catch (err) {
      logger.warn('webhook.signature.invalid', { error: err.message });
      return res.status(400).send(`Webhook signature verification failed: ${err.message}`);
    }

    // Only the configured event type drives the flow. Everything else is a
    // 200 no-op so Stripe stops retrying it.
    if (event.type !== config.stripe.eventType) {
      logger.info('webhook.ignored', { type: event.type, id: event.id });
      return res.status(200).json({ received: true, ignored: true });
    }

    const { name, email, dedupeKey } = extractCustomer(event);

    if (!email) {
      // Nothing to send to. Ack so Stripe doesn't retry, but log loudly.
      logger.warn('webhook.no_email', { type: event.type, id: event.id, dedupeKey });
      return res.status(200).json({ received: true, skipped: 'no_email' });
    }

    try {
      // Enqueue in the background and respond immediately — never send inline
      // (Stripe times webhooks out at ~10s; our sequence spans minutes).
      // A processed-key claim + deterministic jobId make retries idempotent.
      const result = await enqueueOnboarding({ dedupeKey, name, email });
      if (result === 'duplicate') {
        logger.info('webhook.duplicate', { type: event.type, id: event.id, dedupeKey, to: email });
      } else {
        logger.info('webhook.enqueued', { type: event.type, id: event.id, dedupeKey, to: email });
      }
      return res.status(200).json({ received: true, status: result });
    } catch (err) {
      // Enqueue failed (e.g. Redis down). Return 500 so Stripe retries later.
      logger.error('webhook.enqueue.failed', { id: event.id, dedupeKey, error: err.message });
      return res.status(500).json({ error: 'enqueue_failed' });
    }
  }
);

// Global JSON parser for any other (non-webhook) routes, mounted AFTER the
// raw webhook route above.
app.use(express.json());

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

async function main() {
  await verifyTransport();

  // For low volume, run the worker in the same process as the web server.
  // Split into a separate `npm run worker` process to scale independently.
  startWorker();

  app.listen(config.port, () => {
    logger.info('server.listening', {
      port: config.port,
      eventType: config.stripe.eventType,
      delayEmail1Ms: config.delays.email1Ms,
      delayEmail2Ms: config.delays.email2Ms,
    });
  });
}

main().catch((err) => {
  logger.error('startup.failed', { error: err.message });
  process.exit(1);
});
