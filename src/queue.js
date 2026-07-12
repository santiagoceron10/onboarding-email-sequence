import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config.js';

export const QUEUE_NAME = 'onboarding';

// Job names -> processed by the worker.
export const JOB_EMAIL_1 = 'email1';
export const JOB_EMAIL_2 = 'email2';

// BullMQ requires this on the connection for reliable blocking commands.
export const connection = new IORedis(config.redis.url, {
  maxRetriesPerRequest: null,
});

export const onboardingQueue = new Queue(QUEUE_NAME, { connection });

// Shared job options: retry transient failures (e.g. SMTP hiccup) with backoff,
// and keep a bounded history for auditing without unbounded Redis growth.
const defaultJobOpts = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 60 * 60 * 24 * 7, count: 1000 },
  removeOnFail: false,
};

/**
 * Enqueue the two delayed onboarding emails for a paid customer.
 *
 * Deterministic jobIds derived from `dedupeKey` make a retried/duplicated
 * webhook a no-op: BullMQ ignores an add() for a jobId that already exists.
 */
export async function enqueueOnboarding({ dedupeKey, name, email }) {
  const data = { name, email, dedupeKey };

  const results = await Promise.allSettled([
    onboardingQueue.add(JOB_EMAIL_1, data, {
      ...defaultJobOpts,
      jobId: `e1_${dedupeKey}`,
      delay: config.delays.email1Ms,
    }),
    onboardingQueue.add(JOB_EMAIL_2, data, {
      ...defaultJobOpts,
      jobId: `e2_${dedupeKey}`,
      delay: config.delays.email2Ms,
    }),
  ]);

  const failed = results.find((r) => r.status === 'rejected');
  if (failed) {
    throw failed.reason;
  }
}
