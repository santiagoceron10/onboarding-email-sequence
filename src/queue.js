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
// Dedup no longer depends on this retention (see the processed-key claim below),
// so a burst evicting completed jobs can't cause a duplicate send.
const defaultJobOpts = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 60 * 60 * 24 * 7, count: 1000 },
  removeOnFail: false,
};

// How long to remember a processed dedupeKey. Must comfortably exceed Stripe's
// webhook retry window (up to ~3 days) so a late retry is still recognised as a
// duplicate. 4 days gives headroom.
const DEDUP_TTL_SECONDS = 60 * 60 * 24 * 4;

/**
 * Atomically claim a dedupeKey as "processed" using SET NX EX. Returns true if
 * this caller won the claim (first delivery), false if it was already claimed
 * (a Stripe retry / duplicate delivery). Independent of any job's lifetime, so
 * it holds even after completed jobs are evicted under load.
 */
async function claimDedupeKey(dedupeKey) {
  const res = await connection.set(
    `onboarded:${dedupeKey}`,
    '1',
    'EX',
    DEDUP_TTL_SECONDS,
    'NX'
  );
  return res === 'OK';
}

async function releaseDedupeKey(dedupeKey) {
  try {
    await connection.del(`onboarded:${dedupeKey}`);
  } catch {
    // Best-effort rollback; the jobId dedup and TTL are the safety nets.
  }
}

/**
 * Enqueue the Email 1 (thank-you) job for a paid customer.
 *
 * The jobs are *chained*, not scheduled up front: only Email 1 is enqueued
 * here, and the worker enqueues Email 2 (see `enqueueNextSteps`) after Email 1
 * sends successfully. This guarantees ordering — Email 2 can never precede
 * Email 1 even if Email 1 retries on backoff past the t+4m mark, and Email 2
 * is never scheduled at all if Email 1 exhausts its retries.
 *
 * Idempotency has two layers: an explicit processed-key claim (SET NX EX,
 * survives job eviction) plus the deterministic jobId `e1_<dedupeKey>` as a
 * backstop. Returns 'enqueued' on first delivery or 'duplicate' on a retry.
 */
export async function enqueueOnboarding({ dedupeKey, name, email }) {
  const claimed = await claimDedupeKey(dedupeKey);
  if (!claimed) {
    return 'duplicate';
  }

  const data = { name, email, dedupeKey };

  try {
    await onboardingQueue.add(JOB_EMAIL_1, data, {
      ...defaultJobOpts,
      jobId: `e1_${dedupeKey}`,
      delay: config.delays.email1Ms,
    });
  } catch (err) {
    // Enqueue failed after claiming — release the key so Stripe's retry can
    // re-process this payment rather than being silently deduped away.
    await releaseDedupeKey(dedupeKey);
    throw err;
  }

  return 'enqueued';
}

// Remaining gap between the two emails. Email 2 fires this long AFTER Email 1
// actually sends, so total elapsed time still lands near DELAY_EMAIL_2_MS from
// payment on the happy path, while ordering is guaranteed on the sad path.
const email2FollowUpDelayMs = Math.max(
  0,
  config.delays.email2Ms - config.delays.email1Ms
);

/**
 * Enqueue the Email 2 (next steps) job. Called by the worker once Email 1 has
 * sent successfully. Deterministic jobId `e2_<dedupeKey>` keeps this a no-op if
 * the worker somehow runs the chaining step twice.
 */
export async function enqueueNextSteps({ dedupeKey, name, email }) {
  const data = { name, email, dedupeKey };

  await onboardingQueue.add(JOB_EMAIL_2, data, {
    ...defaultJobOpts,
    jobId: `e2_${dedupeKey}`,
    delay: email2FollowUpDelayMs,
  });
}
