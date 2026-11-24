import { and, eq } from 'drizzle-orm';
import { db } from '../../config/db';
import { slackIntegrations } from '../../db/schema';
import { RateLimitEvent } from '../../queues/emailWorker';

async function postToSlackWebhook(
  webhookUrl: string,
  payload: Record<string, unknown>,
  retries = 3
): Promise<boolean> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });

      if (res.ok) return true;

      const body = await res.text();
      console.error(`❌ Slack webhook failed (attempt ${attempt}, status ${res.status}): ${body}`);
    } catch (err) {
      console.warn(
        `⚠️ Slack webhook network error (attempt ${attempt}/${retries}):`,
        err instanceof Error ? err.message : err
      );
    }

    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }

  return false;
}

/**
 * Triggered live by BullMQ worker the instant any sender hits its hourly limit.
 * Safe when Slack is not connected (silently skips without crashing).
 */
export async function sendSlackRateLimitAlert(event: RateLimitEvent): Promise<void> {
  const integration = await db.query.slackIntegrations.findFirst({
    where: and(
      eq(slackIntegrations.userId, event.userId),
      eq(slackIntegrations.isActive, true)
    ),
  });

  if (!integration || !integration.webhookUrl) {
    console.log(
      `ℹ️ Slack not connected for user ${event.userId} — skipping rate-limit notification`
    );
    return;
  }

  const ok = await postToSlackWebhook(integration.webhookUrl, {
    text: `⚠️ ReachInbox Rate Limit Reached for ${event.senderEmail} (${event.hourlyLimit}/hr)`,
    blocks: [
      {
        type: 'header',
        text: {
          type: 'plain_text',
          text: '⚠️ Hourly Email Rate Limit Reached',
          emoji: true,
        },
      },
      {
        type: 'section',
        fields: [
          {
            type: 'mrkdwn',
            text: `*Sender:*\n${event.senderName} (${event.senderEmail})`,
          },
          {
            type: 'mrkdwn',
            text: `*Hourly Limit:*\n${event.hourlyLimit} emails / hour`,
          },
          {
            type: 'mrkdwn',
            text: `*Hour Window (UTC):*\n${event.hourKey}`,
          },
          {
            type: 'mrkdwn',
            text: `*Overflow Rescheduled To:*\n${event.rescheduledTo.toUTCString()}`,
          },
        ],
      },
      {
        type: 'context',
        elements: [
          {
            type: 'mrkdwn',
            text: 'No emails were dropped. Remaining jobs are queued in BullMQ for the next available hour window.',
          },
        ],
      },
    ],
  });

  if (ok) {
    console.log(
      `🔔 Live Slack rate-limit alert sent to #${integration.channelName ?? 'channel'} (${integration.teamName})`
    );
  }
}

export async function sendSlackMessage(
  userId: string,
  text: string
): Promise<{ sent: boolean; channelName?: string | null }> {
  const integration = await db.query.slackIntegrations.findFirst({
    where: and(
      eq(slackIntegrations.userId, userId),
      eq(slackIntegrations.isActive, true)
    ),
  });

  if (!integration || !integration.webhookUrl) {
    return { sent: false };
  }

  const sent = await postToSlackWebhook(integration.webhookUrl, { text });
  return { sent, channelName: integration.channelName };
}