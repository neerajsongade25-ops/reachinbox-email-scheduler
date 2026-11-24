import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { db } from '../../config/db';
import { slackIntegrations } from '../../db/schema';
import { env } from '../../config/env';
import { requireAuth } from '../../middlewares/auth';
import { AppError } from '../../middlewares/errorHandler';
import { sendSlackMessage } from './slack.service';

export const slackRouter = Router();

function getSlackRedirectUri(): string {
  return env.SLACK_REDIRECT_URI || `${env.BACKEND_URL}/api/slack/callback`;
}

// GET /api/slack/auth-url — returns real Slack OAuth v2 authorize URL with signed state
slackRouter.get('/auth-url', requireAuth, (req: Request, res: Response, next: NextFunction) => {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
    return next(
      new AppError('Slack OAuth is not configured. Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET.', 503)
    );
  }

  const state = jwt.sign(
    { userId: req.user!.userId, purpose: 'slack_oauth' },
    env.JWT_SECRET,
    { expiresIn: '10m' }
  );

  const params = new URLSearchParams({
    client_id: env.SLACK_CLIENT_ID,
    scope: 'incoming-webhook',
    redirect_uri: getSlackRedirectUri(),
    state,
  });

  res.json({
    url: `https://slack.com/oauth/v2/authorize?${params.toString()}`,
    redirectUri: getSlackRedirectUri(),
  });
});

// GET /api/slack/callback — Slack redirects here after user clicks Allow
slackRouter.get('/callback', async (req: Request, res: Response) => {
  try {
    const code = String(req.query.code ?? '');
    const state = String(req.query.state ?? '');
    const error = req.query.error ? String(req.query.error) : null;

    if (error || !code || !state || !env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
      return res.redirect(`${env.FRONTEND_URL}/dashboard?slack=error`);
    }

    const decoded = jwt.verify(state, env.JWT_SECRET) as {
      userId: string;
      purpose: string;
    };

    if (decoded.purpose !== 'slack_oauth' || !decoded.userId) {
      return res.redirect(`${env.FRONTEND_URL}/dashboard?slack=invalid_state`);
    }

    // Exchange authorization code with Slack
    const tokenRes = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.SLACK_CLIENT_ID,
        client_secret: env.SLACK_CLIENT_SECRET,
        code,
        redirect_uri: getSlackRedirectUri(),
      }),
    });

    const data = (await tokenRes.json()) as {
      ok: boolean;
      error?: string;
      access_token?: string;
      team?: { id: string; name: string };
      incoming_webhook?: {
        channel: string;
        channel_id: string;
        url: string;
      };
    };

    if (!data.ok || !data.access_token || !data.incoming_webhook?.url || !data.team?.id) {
      console.error('Slack OAuth exchange failed:', data);
      return res.redirect(`${env.FRONTEND_URL}/dashboard?slack=exchange_failed`);
    }

    // Upsert per-user Slack integration (reconnecting overwrites cleanly without redeploy)
    await db
      .insert(slackIntegrations)
      .values({
        userId: decoded.userId,
        teamId: data.team.id,
        teamName: data.team.name,
        channelId: data.incoming_webhook.channel_id,
        channelName: data.incoming_webhook.channel,
        webhookUrl: data.incoming_webhook.url,
        accessToken: data.access_token,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: slackIntegrations.userId,
        set: {
          teamId: data.team.id,
          teamName: data.team.name,
          channelId: data.incoming_webhook.channel_id,
          channelName: data.incoming_webhook.channel,
          webhookUrl: data.incoming_webhook.url,
          accessToken: data.access_token,
          isActive: true,
          updatedAt: new Date(),
        },
      });

    // Send live welcome confirmation message
    await sendSlackMessage(
      decoded.userId,
      `✅ *ReachInbox Scheduler connected!* You will receive real-time alerts in *${data.incoming_webhook.channel}* whenever any sender reaches its hourly email limit.`
    );

    res.redirect(`${env.FRONTEND_URL}/dashboard?slack=connected`);
  } catch (err) {
    console.error('Slack OAuth callback error:', err);
    res.redirect(`${env.FRONTEND_URL}/dashboard?slack=error`);
  }
});

// GET /api/slack/status
slackRouter.get('/status', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const integration = await db.query.slackIntegrations.findFirst({
      where: eq(slackIntegrations.userId, req.user!.userId),
      columns: {
        teamName: true,
        channelName: true,
        isActive: true,
        updatedAt: true,
      },
    });

    if (!integration || !integration.isActive) {
      res.json({ connected: false });
      return;
    }

    res.json({
      connected: true,
      teamName: integration.teamName,
      channelName: integration.channelName,
      updatedAt: integration.updatedAt,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/slack/test — send a live test alert to verify Slack connection
slackRouter.post('/test', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await sendSlackMessage(
      req.user!.userId,
      '🧪 *ReachInbox Test Notification* — Your Slack integration is live and ready for rate-limit alerts!'
    );

    if (!result.sent) {
      throw new AppError('Slack is not connected or failed to deliver message', 400);
    }

    res.json({ message: 'Test notification sent to Slack', channel: result.channelName });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/slack/disconnect — cleanly disconnect without crashing future rate-limit hits
slackRouter.delete('/disconnect', requireAuth, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await db
      .update(slackIntegrations)
      .set({ isActive: false, updatedAt: new Date() })
      .where(eq(slackIntegrations.userId, req.user!.userId));

    res.json({ message: 'Slack disconnected', connected: false });
  } catch (err) {
    next(err);
  }
});