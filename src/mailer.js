import nodemailer from 'nodemailer';
import { config } from './config.js';
import { logger } from './logger.js';
import { buildThankYou, buildNextSteps } from './templates.js';

const transporter = nodemailer.createTransport({
  host: config.smtp.host,
  port: config.smtp.port,
  secure: config.smtp.secure,
  auth: {
    user: config.smtp.user,
    pass: config.smtp.pass,
  },
});

const from = config.smtp.fromName
  ? `"${config.smtp.fromName}" <${config.smtp.fromEmail}>`
  : config.smtp.fromEmail;

/**
 * Verify the SMTP connection at startup and log the result. Non-fatal:
 * a transient verify failure shouldn't stop the worker from booting, since
 * BullMQ retries individual sends anyway.
 */
export async function verifyTransport() {
  try {
    await transporter.verify();
    logger.info('smtp.verify.ok', { host: config.smtp.host, port: config.smtp.port });
    return true;
  } catch (err) {
    logger.error('smtp.verify.failed', { host: config.smtp.host, error: err.message });
    return false;
  }
}

async function send({ to, subject, html }) {
  return transporter.sendMail({ from, to, subject, html });
}

export async function sendThankYou({ name, email }) {
  const { subject, html } = buildThankYou({ name });
  const info = await send({ to: email, subject, html });
  return info.messageId;
}

export async function sendNextSteps({ name, email }) {
  const { subject, html } = buildNextSteps({ name });
  const info = await send({ to: email, subject, html });
  return info.messageId;
}
