import { Worker } from 'bullmq';
import {
  QUEUE_NAME,
  JOB_EMAIL_1,
  JOB_EMAIL_2,
  connection,
  enqueueNextSteps,
} from './queue.js';
import { sendThankYou, sendNextSteps, verifyTransport } from './mailer.js';
import { logger } from './logger.js';

/**
 * Processes onboarding jobs. Runs either in-process (imported by index.js for
 * low-volume single-process deploys) or standalone via `npm run worker`.
 */
export function startWorker() {
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const { name, email, dedupeKey } = job.data;

      if (job.name === JOB_EMAIL_1) {
        const messageId = await sendThankYou({ name, email });
        logger.info('email.sent', { email: JOB_EMAIL_1, dedupeKey, to: email, messageId });
        // Chain Email 2 only after Email 1 has actually sent, so it can never
        // precede the welcome and is never scheduled if Email 1 keeps failing.
        await enqueueNextSteps({ dedupeKey, name, email });
        logger.info('email2.scheduled', { dedupeKey, to: email });
        return { messageId };
      }

      if (job.name === JOB_EMAIL_2) {
        const messageId = await sendNextSteps({ name, email });
        logger.info('email.sent', { email: JOB_EMAIL_2, dedupeKey, to: email, messageId });
        return { messageId };
      }

      // Unknown job name: don't retry forever.
      throw new Error(`Unknown job name: ${job.name}`);
    },
    // The Worker gets its OWN connection (duplicate of the queue's) so its
    // blocking BRPOPLPUSH-style commands can't delay queue.add() on the shared
    // connection — a documented BullMQ pitfall. duplicate() inherits
    // maxRetriesPerRequest: null, which BullMQ requires for workers.
    { connection: connection.duplicate(), concurrency: 5 }
  );

  worker.on('failed', (job, err) => {
    const attemptsMade = job?.attemptsMade ?? 0;
    const maxAttempts = job?.opts?.attempts ?? 1;
    const exhausted = attemptsMade >= maxAttempts;
    logger.error('job.failed', {
      job: job?.name,
      jobId: job?.id,
      dedupeKey: job?.data?.dedupeKey,
      attemptsMade,
      maxAttempts,
      exhausted,
      error: err.message,
    });
  });

  worker.on('completed', (job) => {
    logger.info('job.completed', { job: job.name, jobId: job.id, dedupeKey: job.data?.dedupeKey });
  });

  worker.on('error', (err) => {
    logger.error('worker.error', { error: err.message });
  });

  logger.info('worker.started', { queue: QUEUE_NAME });
  return worker;
}

// When run directly (`node src/worker.js`), boot a standalone worker process.
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('worker.js')) {
  verifyTransport().finally(() => startWorker());
}
