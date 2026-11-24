import {
  backfillAllEmailsToEs,
  deleteEmailFromIndex,
  indexEmailById,
  searchEmailsInEs,
} from '../search/search.service';

import crypto from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../config/db';
import { attachments, emailBatches, emails, senders } from '../../db/schema';
import { env } from '../../config/env';
import { requireAuth } from '../../middlewares/auth';
import { AppError } from '../../middlewares/errorHandler';
import { emailQueue, enqueueEmailJobs, getBullJobId } from '../../queues/emailQueue';
import { parseRecipientsFromCsv, ParsedRecipient, stripHtml } from './csv.utils';

export const emailsRouter = Router();
emailsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB per file
    files: 10,
  },
});

const recipientItemSchema = z.union([
  z.string().email().transform((email) => ({ email: email.toLowerCase(), name: undefined })),
  z.object({
    email: z.string().email().transform((e) => e.toLowerCase()),
    name: z.string().max(255).optional(),
  }),
]);

const scheduleBodySchema = z.object({
  senderId: z.string().uuid().optional(),
  subject: z.string().min(1, 'Subject is required').max(500),
  bodyHtml: z.string().min(1, 'Email body is required'),
  bodyText: z.string().optional(),
  recipients: z.union([z.string(), z.array(recipientItemSchema)]).optional(),
  startTime: z.string().optional(),
  delayBetweenSeconds: z.coerce.number().int().min(0).max(3600).optional(),
  hourlyLimit: z.coerce.number().int().positive().max(10000).optional(),
});

// Hook invoked when a batch of emails is created (used by Elasticsearch in Phase 10)
let onBatchCreated: ((emailIds: string[]) => Promise<void>) | null = null;
export function registerBatchCreatedHook(fn: (emailIds: string[]) => Promise<void>): void {
  onBatchCreated = fn;
}

// POST /api/emails/parse-csv — preview & validate uploaded CSV before scheduling
emailsRouter.post(
  '/parse-csv',
  upload.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new AppError('CSV file is required (field name: file)', 400);
      }

      const recipients = parseRecipientsFromCsv(req.file.buffer);
      res.json({
        count: recipients.length,
        recipients,
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/emails/schedule — supports BOTH application/json AND multipart/form-data (CSV + attachments)
emailsRouter.post(
  '/schedule',
  upload.fields([
    { name: 'csvFile', maxCount: 1 },
    { name: 'attachments', maxCount: 5 },
  ]),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = scheduleBodySchema.parse(req.body);
      const userId = req.user!.userId;
      const files = req.files as
        | { csvFile?: Express.Multer.File[]; attachments?: Express.Multer.File[] }
        | undefined;

      // 1. Resolve sender (explicit senderId or user's default sender)
      const sender = parsed.senderId
        ? await db.query.senders.findFirst({
            where: and(eq(senders.id, parsed.senderId), eq(senders.userId, userId)),
          })
        : await db.query.senders.findFirst({
            where: and(eq(senders.userId, userId), eq(senders.isDefault, true)),
          });

      if (!sender) {
        throw new AppError(
          'No sender configured. Create an Ethereal sender first via POST /api/senders/ethereal',
          400
        );
      }

      // 2. Gather and deduplicate recipients from JSON body + optional CSV file
      const recipientMap = new Map<string, ParsedRecipient>();

      if (parsed.recipients) {
        const rawList =
          typeof parsed.recipients === 'string'
            ? (JSON.parse(parsed.recipients) as unknown[])
            : parsed.recipients;

        const validatedList = z.array(recipientItemSchema).parse(rawList);
        for (const r of validatedList) {
          recipientMap.set(r.email, r);
        }
      }

      if (files?.csvFile?.[0]) {
        const csvRecipients = parseRecipientsFromCsv(files.csvFile[0].buffer);
        for (const r of csvRecipients) {
          recipientMap.set(r.email, r);
        }
      }

      const recipients = Array.from(recipientMap.values());
      if (recipients.length === 0) {
        throw new AppError('Provide at least one valid recipient email or CSV file', 400);
      }

      // 3. Resolve scheduling timing and limits
      const startTime = parsed.startTime ? new Date(parsed.startTime) : new Date();
      if (Number.isNaN(startTime.getTime())) {
        throw new AppError('Invalid startTime format (use ISO 8601 string)', 400);
      }

      const minDelaySec = Math.ceil(env.MIN_DELAY_BETWEEN_EMAILS_MS / 1000);
      const delayBetweenSeconds = Math.max(minDelaySec, parsed.delayBetweenSeconds ?? minDelaySec);
      const hourlyLimit = parsed.hourlyLimit ?? sender.hourlyLimit;
      const bodyText = parsed.bodyText?.trim() || stripHtml(parsed.bodyHtml);

      // 4. Create batch + attachments + email rows inside a DB transaction
      const result = await db.transaction(async (tx) => {
        const [batch] = await tx
          .insert(emailBatches)
          .values({
            userId,
            senderId: sender.id,
            subject: parsed.subject,
            bodyHtml: parsed.bodyHtml,
            bodyText,
            startTime,
            delayBetweenSeconds,
            hourlyLimit,
            totalRecipients: recipients.length,
          })
          .returning();

        // Persist attachments in Postgres so they survive container restarts
        const uploadedAttachments = files?.attachments ?? [];
        if (uploadedAttachments.length > 0) {
          await tx.insert(attachments).values(
            uploadedAttachments.map((file) => ({
              batchId: batch.id,
              filename: file.originalname,
              mimeType: file.mimetype,
              sizeBytes: file.size,
              contentBase64: file.buffer.toString('base64'),
            }))
          );
        }

        const baseMs = startTime.getTime();
        const emailRowsToInsert = recipients.map((r, index) => {
          const emailId = crypto.randomUUID();
          const scheduledAt = new Date(baseMs + index * delayBetweenSeconds * 1000);

          return {
            id: emailId,
            batchId: batch.id,
            userId,
            senderId: sender.id,
            recipientEmail: r.email,
            recipientName: r.name ?? null,
            subject: parsed.subject,
            bodyHtml: parsed.bodyHtml,
            bodyText,
            status: 'scheduled' as const,
            scheduledAt,
            bullJobId: getBullJobId(emailId),
            idempotencyKey: `${batch.id}:${r.email}`,
          };
        });

        await tx.insert(emails).values(emailRowsToInsert);

        return { batch, emailRows: emailRowsToInsert, attachmentCount: uploadedAttachments.length };
      });

      // 5. Enqueue persistent delayed jobs into BullMQ + Redis
      await enqueueEmailJobs(
        result.emailRows.map((row) => ({
          emailId: row.id,
          batchId: row.batchId,
          userId: row.userId,
          senderId: row.senderId,
          scheduledAt: row.scheduledAt,
        }))
      );

      if (onBatchCreated) {
        onBatchCreated(result.emailRows.map((r) => r.id)).catch(() => {});
      }

      res.status(201).json({
        message: `Scheduled ${result.emailRows.length} email(s)`,
        batch: {
          id: result.batch.id,
          senderEmail: sender.email,
          subject: result.batch.subject,
          startTime: result.batch.startTime,
          delayBetweenSeconds: result.batch.delayBetweenSeconds,
          hourlyLimit: result.batch.hourlyLimit,
          totalRecipients: result.batch.totalRecipients,
          attachmentCount: result.attachmentCount,
        },
        emails: result.emailRows.slice(0, 20).map((r) => ({
          id: r.id,
          recipientEmail: r.recipientEmail,
          status: r.status,
          scheduledAt: r.scheduledAt,
          bullJobId: r.bullJobId,
        })),
      });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/emails/stats — sidebar badge counts + live BullMQ queue counts
emailsRouter.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;

    const statusRows = await db
      .select({
        status: emails.status,
        count: sql<number>`count(*)::int`,
      })
      .from(emails)
      .where(eq(emails.userId, userId))
      .groupBy(emails.status);

    const counts: Record<string, number> = {
      scheduled: 0,
      rate_limited: 0,
      processing: 0,
      sent: 0,
      failed: 0,
    };

    for (const row of statusRows) {
      counts[row.status] = row.count;
    }

    const queueCounts = await emailQueue.getJobCounts(
      'waiting',
      'delayed',
      'active',
      'completed',
      'failed'
    );

    res.json({
      emails: {
        scheduled: counts.scheduled + counts.rate_limited + counts.processing,
        sent: counts.sent,
        failed: counts.failed,
        breakdown: counts,
      },
      queue: queueCounts,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/emails?status=scheduled|sent|failed&page=1&limit=20
emailsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const statusParam = String(req.query.status || 'scheduled');
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const conditions = [eq(emails.userId, userId)];

    if (statusParam === 'scheduled') {
      conditions.push(inArray(emails.status, ['scheduled', 'rate_limited', 'processing']));
    } else if (statusParam === 'sent') {
      conditions.push(eq(emails.status, 'sent'));
    } else if (statusParam === 'failed') {
      conditions.push(eq(emails.status, 'failed'));
    }

    const [items, totalResult] = await Promise.all([
      db
        .select({
          id: emails.id,
          batchId: emails.batchId,
          senderId: emails.senderId,
          senderName: senders.name,
          senderEmail: senders.email,
          recipientEmail: emails.recipientEmail,
          recipientName: emails.recipientName,
          subject: emails.subject,
          bodyText: emails.bodyText,
          status: emails.status,
          scheduledAt: emails.scheduledAt,
          sentAt: emails.sentAt,
          etherealPreviewUrl: emails.etherealPreviewUrl,
          errorMessage: emails.errorMessage,
          isStarred: emails.isStarred,
          createdAt: emails.createdAt,
        })
        .from(emails)
        .innerJoin(senders, eq(emails.senderId, senders.id))
        .where(and(...conditions))
        .orderBy(
          statusParam === 'sent' ? desc(emails.sentAt) : desc(emails.scheduledAt)
        )
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(emails)
        .where(and(...conditions)),
    ]);

    res.json({
      emails: items,
      pagination: {
        page,
        limit,
        total: totalResult[0]?.count ?? 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/emails/search?q=crash&status=sent|scheduled|failed|all&page=1&limit=20
emailsRouter.get('/search', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user!.userId;
    const q = String(req.query.q ?? '');
    const status = req.query.status ? String(req.query.status) : undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const result = await searchEmailsInEs({
      userId,
      query: q,
      status: status === 'all' ? undefined : status,
      page,
      limit,
    });

    res.json({
      emails: result.emails,
      engine: result.engine,
      pagination: {
        page,
        limit,
        total: result.total,
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/emails/reindex — manual Elasticsearch sync trigger
emailsRouter.post('/reindex', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const count = await backfillAllEmailsToEs();
    res.json({ message: `Reindexed ${count} email(s) into Elasticsearch`, count });
  } catch (err) {
    next(err);
  }
});



// GET /api/emails/:id — full email detail + attachments metadata
emailsRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const emailId = String(req.params.id);
    const userId = req.user!.userId;

    const rows = await db
      .select({
        id: emails.id,
        batchId: emails.batchId,
        senderId: emails.senderId,
        senderName: senders.name,
        senderEmail: senders.email,
        recipientEmail: emails.recipientEmail,
        recipientName: emails.recipientName,
        subject: emails.subject,
        bodyHtml: emails.bodyHtml,
        bodyText: emails.bodyText,
        status: emails.status,
        scheduledAt: emails.scheduledAt,
        sentAt: emails.sentAt,
        bullJobId: emails.bullJobId,
        etherealMessageId: emails.etherealMessageId,
        etherealPreviewUrl: emails.etherealPreviewUrl,
        errorMessage: emails.errorMessage,
        attemptCount: emails.attemptCount,
        isStarred: emails.isStarred,
        createdAt: emails.createdAt,
      })
      .from(emails)
      .innerJoin(senders, eq(emails.senderId, senders.id))
      .where(and(eq(emails.id, emailId), eq(emails.userId, userId)))
      .limit(1);

    if (rows.length === 0) {
      throw new AppError('Email not found', 404);
    }

    const emailAttachments = await db
      .select({
        id: attachments.id,
        filename: attachments.filename,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
      })
      .from(attachments)
      .where(eq(attachments.batchId, rows[0].batchId));

    res.json({
      email: {
        ...rows[0],
        attachments: emailAttachments,
      },
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/emails/:id/attachments/:attachmentId — download/preview an attachment
emailsRouter.get(
  '/:id/attachments/:attachmentId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const emailId = String(req.params.id);
      const attachmentId = String(req.params.attachmentId);

      const emailRow = await db.query.emails.findFirst({
        where: and(eq(emails.id, emailId), eq(emails.userId, req.user!.userId)),
      });

      if (!emailRow) {
        throw new AppError('Email not found', 404);
      }

      const file = await db.query.attachments.findFirst({
        where: and(
          eq(attachments.id, attachmentId),
          eq(attachments.batchId, emailRow.batchId)
        ),
      });

      if (!file) {
        throw new AppError('Attachment not found', 404);
      }

      const buffer = Buffer.from(file.contentBase64, 'base64');
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${file.filename}"`);
      res.send(buffer);
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/emails/:id/star — toggle star icon from Figma dashboard/detail view
emailsRouter.patch('/:id/star', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const emailId = String(req.params.id);

    const existing = await db.query.emails.findFirst({
      where: and(eq(emails.id, emailId), eq(emails.userId, req.user!.userId)),
    });

    if (!existing) {
      throw new AppError('Email not found', 404);
    }

    const [updated] = await db
      .update(emails)
      .set({ isStarred: !existing.isStarred, updatedAt: new Date() })
      .where(eq(emails.id, emailId))
      .returning({ id: emails.id, isStarred: emails.isStarred });

      indexEmailById(emailId).catch(() => {});

    res.json({ email: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/emails/:id — cancel pending BullMQ job (if scheduled) and delete record
emailsRouter.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const emailId = String(req.params.id);

    const existing = await db.query.emails.findFirst({
      where: and(eq(emails.id, emailId), eq(emails.userId, req.user!.userId)),
    });

    if (!existing) {
      throw new AppError('Email not found', 404);
    }

    if (existing.bullJobId) {
      const job = await emailQueue.getJob(existing.bullJobId);
      if (job) {
        await job.remove().catch(() => {});
      }
    }

    await db.delete(emails).where(eq(emails.id, emailId));
    deleteEmailFromIndex(emailId).catch(() => {});
    res.json({ message: 'Email deleted', id: emailId });
  } catch (err) {
    next(err);
  }
});