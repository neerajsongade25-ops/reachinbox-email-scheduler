import express, { Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { pool } from './config/db';
import { redis } from './config/redis';
import { esClient } from './config/elasticsearch';
import { authRouter } from './modules/auth/auth.routes';
import { sendersRouter } from './modules/senders/senders.routes';
import { emailsRouter } from './modules/emails/emails.routes';
import { createBullBoardRouter } from './queues/emailQueue';
import { errorHandler } from './middlewares/errorHandler';

import { slackRouter } from './modules/slack/slack.routes';

export const app = express();

app.use(
  cors({
    origin: env.FRONTEND_URL,
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));


app.get('/api/health', async (_req: Request, res: Response) => {
  const checks = {
    postgres: 'down',
    redis: 'down',
    elasticsearch: 'down',
  };

  try {
    await pool.query('SELECT 1');
    checks.postgres = 'up';
  } catch (err) {
    console.error('Postgres health check failed:', err);
  }

  try {
    const pong = await redis.ping();
    if (pong === 'PONG') checks.redis = 'up';
  } catch (err) {
    console.error('Redis health check failed:', err);
  }

  try {
    const alive = await esClient.ping();
    if (alive) checks.elasticsearch = 'up';
  } catch (err) {
    console.error('Elasticsearch health check failed:', err);
  }

  const coreHealthy = checks.postgres === 'up' && checks.redis === 'up';

  res.status(coreHealthy ? 200 : 503).json({
    status: coreHealthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    services: checks,
  });
});

// Live BullMQ Queue Dashboard
app.use('/admin/queues', createBullBoardRouter());

// API Routes
app.use('/api/auth', authRouter);
app.use('/api/senders', sendersRouter);
app.use('/api/emails', emailsRouter);
app.use('/api/slack', slackRouter);

app.use(errorHandler);