import dotenv from 'dotenv';

dotenv.config();

/**
 * Centralised, validated configuration. Fail fast at boot if something
 * required is missing rather than discovering it mid-webhook.
 */

function required(name) {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function intFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Environment variable ${name} must be an integer, got "${raw}"`);
  }
  return parsed;
}

const SUPPORTED_EVENTS = new Set([
  'checkout.session.completed',
  'invoice.paid',
  'charge.succeeded',
]);

const stripeEventType = optional('STRIPE_EVENT_TYPE', 'checkout.session.completed');
if (!SUPPORTED_EVENTS.has(stripeEventType)) {
  throw new Error(
    `STRIPE_EVENT_TYPE "${stripeEventType}" is not supported. ` +
      `Use one of: ${[...SUPPORTED_EVENTS].join(', ')}`
  );
}

export const config = {
  port: intFromEnv('PORT', 3000),

  stripe: {
    secretKey: required('STRIPE_SECRET_KEY'),
    webhookSecret: required('STRIPE_WEBHOOK_SECRET'),
    eventType: stripeEventType,
  },

  redis: {
    url: required('REDIS_URL'),
  },

  smtp: {
    host: required('SMTP_HOST'),
    port: intFromEnv('SMTP_PORT', 587),
    secure: optional('SMTP_SECURE', 'false') === 'true',
    user: required('SMTP_USER'),
    pass: required('SMTP_PASS'),
    fromEmail: required('FROM_EMAIL'),
    fromName: optional('FROM_NAME', ''),
  },

  content: {
    calendlyLink: required('CALENDLY_LINK'),
    companyName: optional('COMPANY_NAME', ''),
    yourName: optional('YOUR_NAME', optional('FROM_NAME', '')),
    yourTitle: optional('YOUR_TITLE', ''),
    callLength: optional('CALL_LENGTH', '30 minutes'),
  },

  delays: {
    email1Ms: intFromEnv('DELAY_EMAIL_1_MS', 60000),
    email2Ms: intFromEnv('DELAY_EMAIL_2_MS', 240000),
  },
};
