import { Router, Request, Response, NextFunction } from 'express';
import nodemailer from 'nodemailer';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../config/db';
import { senders } from '../../db/schema';
import { env } from '../../config/env';
import { requireAuth } from '../../middlewares/auth';
import { AppError } from '../../middlewares/errorHandler';

export const sendersRouter = Router();
sendersRouter.use(requireAuth);

const createEtherealSchema = z.object({
  name: z.string().min(1).max(100).default('ReachInbox Sender'),
  hourlyLimit: z.coerce.number().int().positive().max(10000).optional(),
});

const createManualSenderSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().email(),
  smtpHost: z.string().min(1).default('smtp.ethereal.email'),
  smtpPort: z.coerce.number().int().positive().default(587),
  smtpUser: z.string().min(1),
  smtpPass: z.string().min(1),
  hourlyLimit: z.coerce.number().int().positive().max(10000).optional(),
});

// GET /api/senders — list all senders for logged-in user
sendersRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const list = await db
      .select({
        id: senders.id,
        name: senders.name,
        email: senders.email,
        smtpHost: senders.smtpHost,
        smtpPort: senders.smtpPort,
        smtpUser: senders.smtpUser,
        hourlyLimit: senders.hourlyLimit,
        isDefault: senders.isDefault,
        createdAt: senders.createdAt,
      })
      .from(senders)
      .where(eq(senders.userId, req.user!.userId))
      .orderBy(desc(senders.isDefault), desc(senders.createdAt));

    res.json({ senders: list });
  } catch (err) {
    next(err);
  }
});

// POST /api/senders/ethereal — auto-generate a fresh Ethereal SMTP account
sendersRouter.post('/ethereal', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = createEtherealSchema.parse(req.body ?? {});

    // Generates a live Ethereal Email test inbox via Nodemailer
    const testAccount = await nodemailer.createTestAccount();

    const existingSenders = await db
      .select({ id: senders.id })
      .from(senders)
      .where(eq(senders.userId, req.user!.userId));

    const [created] = await db
      .insert(senders)
      .values({
        userId: req.user!.userId,
        name: data.name,
        email: testAccount.user,
        smtpHost: testAccount.smtp.host,
        smtpPort: testAccount.smtp.port,
        smtpUser: testAccount.user,
        smtpPass: testAccount.pass,
        hourlyLimit: data.hourlyLimit ?? env.MAX_EMAILS_PER_HOUR_PER_SENDER,
        isDefault: existingSenders.length === 0,
      })
      .returning({
        id: senders.id,
        name: senders.name,
        email: senders.email,
        smtpHost: senders.smtpHost,
        smtpPort: senders.smtpPort,
        smtpUser: senders.smtpUser,
        hourlyLimit: senders.hourlyLimit,
        isDefault: senders.isDefault,
        createdAt: senders.createdAt,
      });

    res.status(201).json({
      sender: created,
      etherealWebUrl: 'https://ethereal.email/login',
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/senders — add manual SMTP / Ethereal credentials
sendersRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = createManualSenderSchema.parse(req.body);

    const existingSenders = await db
      .select({ id: senders.id })
      .from(senders)
      .where(eq(senders.userId, req.user!.userId));

    const [created] = await db
      .insert(senders)
      .values({
        userId: req.user!.userId,
        name: data.name,
        email: data.email,
        smtpHost: data.smtpHost,
        smtpPort: data.smtpPort,
        smtpUser: data.smtpUser,
        smtpPass: data.smtpPass,
        hourlyLimit: data.hourlyLimit ?? env.MAX_EMAILS_PER_HOUR_PER_SENDER,
        isDefault: existingSenders.length === 0,
      })
      .returning({
        id: senders.id,
        name: senders.name,
        email: senders.email,
        smtpHost: senders.smtpHost,
        smtpPort: senders.smtpPort,
        smtpUser: senders.smtpUser,
        hourlyLimit: senders.hourlyLimit,
        isDefault: senders.isDefault,
        createdAt: senders.createdAt,
      });

    res.status(201).json({ sender: created });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/senders/:id/default — mark a sender as default
sendersRouter.patch('/:id/default', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const senderId = String(req.params.id);

    const target = await db.query.senders.findFirst({
      where: and(eq(senders.id, senderId), eq(senders.userId, req.user!.userId)),
    });

    if (!target) {
      throw new AppError('Sender not found', 404);
    }

    await db
      .update(senders)
      .set({ isDefault: false })
      .where(eq(senders.userId, req.user!.userId));

    const [updated] = await db
      .update(senders)
      .set({ isDefault: true, updatedAt: new Date() })
      .where(eq(senders.id, senderId))
      .returning({
        id: senders.id,
        name: senders.name,
        email: senders.email,
        isDefault: senders.isDefault,
      });

    res.json({ sender: updated });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/senders/:id
sendersRouter.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const senderId = String(req.params.id);

    const deleted = await db
      .delete(senders)
      .where(and(eq(senders.id, senderId), eq(senders.userId, req.user!.userId)))
      .returning({ id: senders.id });

    if (deleted.length === 0) {
      throw new AppError('Sender not found', 404);
    }

    res.json({ message: 'Sender deleted', id: senderId });
  } catch (err) {
    next(err);
  }
});