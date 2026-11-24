import { Queue } from 'bullmq';
import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { inArray } from 'drizzle-orm';
import { getBullMQConnection } from '../config/redis';
import { db } from '../config/db';
import { emails } from '../db/schema';

export const EMAIL_QUEUE_NAME = 'email-send-queue';

export interface EmailJobData {
  emailId: string;
  batchId: string;
  userId: string;
  senderId: string;
}

export const emailQueue = new Queue<EmailJobData>(EMAIL_QUEUE_NAME, {
  connection: getBullMQConnection(),
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
    removeOnComplete: {
      count: 1000,
      age: 7 * 24 * 3600,
    },
    removeOnFail: {
      count: 1000,
      age: 14 * 24 * 3600,
    },
  },
});

export function getBullJobId(emailId: string): string {
  return `email-${emailId}`;
}

export async function enqueueEmailJobs(
  jobs: Array<{
    emailId: string;
    batchId: string;
    userId: string;
    senderId: string;
    scheduledAt: Date;
  }>
): Promise<void> {
  if (jobs.length === 0) return;

  const now = Date.now();
  const CHUNK_SIZE = 500;

  for (let i = 0; i < jobs.length; i += CHUNK_SIZE) {
    const chunk = jobs.slice(i, i + CHUNK_SIZE);
    await emailQueue.addBulk(
      chunk.map((item) => ({
        name: 'send-email',
        data: {
          emailId: item.emailId,
          batchId: item.batchId,
          userId: item.userId,
          senderId: item.senderId,
        },
        opts: {
          jobId: getBullJobId(item.emailId),
          delay: Math.max(0, item.scheduledAt.getTime() - now),
        },
      }))
    );
  }
}

/**
 * Restart Recovery:
 * Ensures any 'scheduled' or 'rate_limited' emails in PostgreSQL that
 * didn't make it into Redis (e.g., crash right after DB commit) are re-enqueued
 * without duplicating existing Redis jobs.
 * Note: 'processing' emails are NOT blindly re-enqueued to avoid duplicate SMTP sends.
 */
export async function reconcilePendingEmails(): Promise<void> {
  const pending = await db
    .select({
      id: emails.id,
      batchId: emails.batchId,
      userId: emails.userId,
      senderId: emails.senderId,
      scheduledAt: emails.scheduledAt,
    })
    .from(emails)
    .where(inArray(emails.status, ['scheduled', 'rate_limited']));

  let recovered = 0;
  for (const row of pending) {
    const jobId = getBullJobId(row.id);
    const existing = await emailQueue.getJob(jobId);
    if (!existing) {
      await emailQueue.add(
        'send-email',
        {
          emailId: row.id,
          batchId: row.batchId,
          userId: row.userId,
          senderId: row.senderId,
        },
        {
          jobId,
          delay: Math.max(0, row.scheduledAt.getTime() - Date.now()),
        }
      );
      recovered++;
    }
  }

  console.log(
    `🔄 Queue reconciliation complete: ${pending.length} pending in DB, ${recovered} recovered into Redis`
  );
}

// Live BullMQ Dashboard mounted at /admin/queues
export function createBullBoardRouter() {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath('/admin/queues');

  createBullBoard({
    queues: [new BullMQAdapter(emailQueue)],
    serverAdapter,
  });

  return serverAdapter.getRouter();
}