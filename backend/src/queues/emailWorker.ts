import { Worker, Job, DelayedError } from 'bullmq';
import nodemailer, { TransportOptions, Transporter } from 'nodemailer';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../config/db';
import { attachments, emailBatches, emails, senders } from '../db/schema';
import { env } from '../config/env';
import { getBullMQConnection } from '../config/redis';
import { EMAIL_QUEUE_NAME, EmailJobData } from './emailQueue';
import {
  claimHourlySlot,
  computeNextAvailableSlotMs,
  isHourlyLimitReached,
  releaseHourlySlot,
  reserveSenderDelaySlot,
  shouldNotifyRateLimitHit,
} from './rateLimiter';

export interface RateLimitEvent {
  userId: string;
  senderId: string;
  senderEmail: string;
  senderName: string;
  hourlyLimit: number;
  hourKey: string;
  rescheduledTo: Date;
}

type RateLimitHook = (event: RateLimitEvent) => Promise<void>;
type EmailChangedHook = (emailId: string) => Promise<void>;

let onRateLimitHit: RateLimitHook | null = null;
let onEmailChanged: EmailChangedHook | null = null;

export function registerRateLimitHook(fn: RateLimitHook): void {
  onRateLimitHit = fn;
}

export function registerEmailChangedHook(fn: EmailChangedHook): void {
  onEmailChanged = fn;
}

// Cache Nodemailer transporters per sender to avoid opening fresh TLS sockets per email
const transporterCache = new Map<string, Transporter>();

function getTransporter(sender: {
  id: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
}): Transporter {
  const cacheKey = `${sender.id}:${sender.smtpHost}:${sender.smtpPort}:${sender.smtpUser}`;
  const cached = transporterCache.get(cacheKey);
  if (cached) return cached;

  const transporter = nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpPort === 465,
    family: 4, // Prevent IPv6 NAT64 timeouts
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000,
    auth: {
      user: sender.smtpUser,
      pass: sender.smtpPass,
    },
  } as TransportOptions);

  transporterCache.set(cacheKey, transporter);
  return transporter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function rescheduleForRateLimit(
  job: Job<EmailJobData>,
  token: string | undefined,
  params: {
    emailId: string;
    userId: string;
    sender: { id: string; name: string; email: string };
    hourlyLimit: number;
    delayBetweenMs: number;
    hourKey: string;
  }
): Promise<never> {
  const nextRunAtMs = await computeNextAvailableSlotMs(
    params.sender.id,
    params.hourlyLimit,
    params.delayBetweenMs
  );
  const nextDate = new Date(nextRunAtMs);

  await db
    .update(emails)
    .set({
      status: 'rate_limited',
      scheduledAt: nextDate,
      errorMessage: `Hourly limit (${params.hourlyLimit}/hr) reached. Rescheduled to ${nextDate.toISOString()}`,
      updatedAt: new Date(),
    })
    .where(eq(emails.id, params.emailId));

  // Fire Slack notification at most once per sender per hour window
  const shouldNotify = await shouldNotifyRateLimitHit(params.sender.id, params.hourKey);
  if (shouldNotify) {
    console.warn(
      `⚠️ Rate limit reached for sender ${params.sender.email} (${params.hourlyLimit}/hr in ${params.hourKey}). Rescheduling overflow to ${nextDate.toISOString()}`
    );
    if (onRateLimitHit) {
      onRateLimitHit({
        userId: params.userId,
        senderId: params.sender.id,
        senderEmail: params.sender.email,
        senderName: params.sender.name,
        hourlyLimit: params.hourlyLimit,
        hourKey: params.hourKey,
        rescheduledTo: nextDate,
      }).catch((err) => console.error('Rate-limit hook error:', err));
    }
  }

  if (onEmailChanged) {
    onEmailChanged(params.emailId).catch(() => {});
  }

  await job.moveToDelayed(nextRunAtMs, token);
  throw new DelayedError();
}

async function processEmailJob(job: Job<EmailJobData>, token?: string): Promise<void> {
  const { emailId } = job.data;

  // 1. Fetch email, sender, and batch
  const emailRecord = await db.query.emails.findFirst({
    where: eq(emails.id, emailId),
  });

  if (!emailRecord) {
    console.warn(`⚠️ Email ${emailId} not found in DB — skipping`);
    return;
  }

  // Idempotency guard: never re-send already delivered or currently-processing emails
  if (emailRecord.status === 'sent') {
    console.log(`ℹ️ Email ${emailId} already sent — skipping duplicate execution`);
    return;
  }

  const [sender, batch] = await Promise.all([
    db.query.senders.findFirst({ where: eq(senders.id, emailRecord.senderId) }),
    db.query.emailBatches.findFirst({ where: eq(emailBatches.id, emailRecord.batchId) }),
  ]);

  if (!sender || !batch) {
    await db
      .update(emails)
      .set({
        status: 'failed',
        errorMessage: 'Sender or batch configuration no longer exists',
        updatedAt: new Date(),
      })
      .where(eq(emails.id, emailId));
    return;
  }

  // Effective limits: respect the strictest configured limit between batch, sender, and env
  const effectiveHourlyLimit = Math.max(
    1,
    Math.min(batch.hourlyLimit, sender.hourlyLimit)
  );
  const effectiveDelayMs = Math.max(
    env.MIN_DELAY_BETWEEN_EMAILS_MS,
    batch.delayBetweenSeconds * 1000
  );

  // 2. Fast pre-check: if hourly limit is already exhausted, reschedule immediately
  const preCheck = await isHourlyLimitReached(sender.id, effectiveHourlyLimit);
  if (preCheck.reached) {
    await rescheduleForRateLimit(job, token, {
      emailId,
      userId: emailRecord.userId,
      sender,
      hourlyLimit: effectiveHourlyLimit,
      delayBetweenMs: effectiveDelayMs,
      hourKey: preCheck.hourKey,
    });
  }

  // 3. Enforce minimum delay between sends for this sender across concurrent workers
  const throttle = await reserveSenderDelaySlot(sender.id, effectiveDelayMs);
  if (!throttle.reserved) {
    // Queue backlog for this sender is > 10s; yield worker slot cleanly
    await job.moveToDelayed(Date.now() + throttle.waitMs, token);
    throw new DelayedError();
  }
  if (throttle.waitMs > 0) {
    await sleep(throttle.waitMs);
  }

  // 4. Atomically claim an hourly rate-limit slot in Redis
  const slot = await claimHourlySlot(sender.id, effectiveHourlyLimit);
  if (!slot.allowed) {
    await rescheduleForRateLimit(job, token, {
      emailId,
      userId: emailRecord.userId,
      sender,
      hourlyLimit: effectiveHourlyLimit,
      delayBetweenMs: effectiveDelayMs,
      hourKey: slot.hourKey,
    });
  }

  // 5. Atomic DB state lock ('scheduled' | 'rate_limited' -> 'processing')
  const locked = await db
    .update(emails)
    .set({
      status: 'processing',
      attemptCount: sql`${emails.attemptCount} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(emails.id, emailId), inArray(emails.status, ['scheduled', 'rate_limited'])))
    .returning({ id: emails.id });

  if (locked.length === 0) {
    // Another worker already claimed or completed this email
    await releaseHourlySlot(sender.id, slot.hourKey);
    return;
  }

  try {
    // 6. Load any attachments for this batch
    const batchAttachments = await db
      .select({
        filename: attachments.filename,
        mimeType: attachments.mimeType,
        contentBase64: attachments.contentBase64,
      })
      .from(attachments)
      .where(eq(attachments.batchId, emailRecord.batchId));

    // 7. Send via Ethereal SMTP
    const transporter = getTransporter(sender);
    const info = await transporter.sendMail({
      from: `"${sender.name}" <${sender.email}>`,
      to: emailRecord.recipientName
        ? `"${emailRecord.recipientName}" <${emailRecord.recipientEmail}>`
        : emailRecord.recipientEmail,
      subject: emailRecord.subject,
      html: emailRecord.bodyHtml,
      text: emailRecord.bodyText || undefined,
      attachments: batchAttachments.map((file) => ({
        filename: file.filename,
        content: Buffer.from(file.contentBase64, 'base64'),
        contentType: file.mimeType,
      })),
    });

    const previewUrl = nodemailer.getTestMessageUrl(info) || null;

    // 8. Mark as sent in PostgreSQL
    await db
      .update(emails)
      .set({
        status: 'sent',
        sentAt: new Date(),
        etherealMessageId: info.messageId,
        etherealPreviewUrl: previewUrl,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(emails.id, emailId));

    console.log(
      `📧 Sent email ${emailId} -> ${emailRecord.recipientEmail} (slot ${slot.count}/${effectiveHourlyLimit}) | Preview: ${previewUrl ?? 'N/A'}`
    );

    if (onEmailChanged) {
      onEmailChanged(emailId).catch(() => {});
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'SMTP delivery failed';
    const maxAttempts = job.opts.attempts ?? 3;
    const isFinalAttempt = job.attemptsMade + 1 >= maxAttempts;

    // Release hourly counter since SMTP send did not succeed
    await releaseHourlySlot(sender.id, slot.hourKey);

    await db
      .update(emails)
      .set({
        // Return to 'scheduled' if BullMQ will retry, otherwise mark 'failed'
        status: isFinalAttempt ? 'failed' : 'scheduled',
        errorMessage: message,
        updatedAt: new Date(),
      })
      .where(eq(emails.id, emailId));

    if (onEmailChanged) {
      onEmailChanged(emailId).catch(() => {});
    }

    throw err;
  }
}

export function startEmailWorker(): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(EMAIL_QUEUE_NAME, processEmailJob, {
    connection: getBullMQConnection(),
    concurrency: env.WORKER_CONCURRENCY,
  });

  worker.on('ready', () => {
    console.log(`⚙️  Email worker started (concurrency=${env.WORKER_CONCURRENCY})`);
  });

  worker.on('failed', (job, err) => {
    console.error(`❌ Job ${job?.id} failed (attempt ${job?.attemptsMade}): ${err.message}`);
  });

  worker.on('error', (err) => {
    console.error('❌ Worker error:', err.message);
  });

  return worker;
}