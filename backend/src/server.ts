import dns from 'dns';
dns.setDefaultResultOrder('ipv4first');

import { app } from './app';
import { env } from './config/env';
import {
  registerEmailChangedHook,
  registerRateLimitHook,
  startEmailWorker,
} from './queues/emailWorker';
import { emailQueue, reconcilePendingEmails } from './queues/emailQueue';
import { registerBatchCreatedHook } from './modules/emails/emails.routes';
import {
  indexEmailById,
  indexEmailsByIds,
  initElasticsearchIndex,
} from './modules/search/search.service';
import { sendSlackRateLimitAlert } from './modules/slack/slack.service';
import { pool } from './config/db';
import { redis } from './config/redis';

async function bootstrap() {
  // 1. Register real-time Elasticsearch & Slack hooks
  registerBatchCreatedHook(indexEmailsByIds);
  registerEmailChangedHook(indexEmailById);
  registerRateLimitHook(sendSlackRateLimitAlert);

  // 2. Initialize Elasticsearch index & backfill existing DB emails
  await initElasticsearchIndex();

  // 3. Start BullMQ worker & reconcile any DB-pending emails
  const worker = startEmailWorker();
  await reconcilePendingEmails();

  const server = app.listen(env.PORT, () => {
    console.log(`🚀 Server running on http://localhost:${env.PORT}`);
    console.log(`📊 BullMQ Dashboard: http://localhost:${env.PORT}/admin/queues`);
  });

  const shutdown = async (signal: string) => {
    console.log(`\n🛑 ${signal} received — shutting down gracefully...`);
    server.close();
    await worker.close();
    await emailQueue.close();
    await pool.end();
    redis.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error('❌ Failed to start server:', err);
  process.exit(1);
});