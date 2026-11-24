import { Router, Request, Response, NextFunction } from 'express';
import { eq, or } from 'drizzle-orm';
import { db } from '../../config/db';
import { users } from '../../db/schema';
import { env } from '../../config/env';
import { AppError } from '../../middlewares/errorHandler';
import { setAuthCookie, signToken } from './auth.utils';

export const googleAuthRouter = Router();

function getGoogleRedirectUri(): string {
  return `${env.BACKEND_URL}/api/auth/google/callback`;
}

// GET /api/auth/google — redirects browser to Google consent screen
googleAuthRouter.get('/', (_req: Request, res: Response, next: NextFunction) => {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return next(
      new AppError('Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.', 503)
    );
  }

  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: getGoogleRedirectUri(),
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'offline',
    prompt: 'select_account',
  });

  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
});

// GET /api/auth/google/callback — exchanges code, upserts user, issues JWT
googleAuthRouter.get('/callback', async (req: Request, res: Response) => {
  try {
    const code = String(req.query.code ?? '');
    if (!code || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return res.redirect(`${env.FRONTEND_URL}/login?error=google_auth_failed`);
    }

    // 1. Exchange authorization code for access token
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: getGoogleRedirectUri(),
        grant_type: 'authorization_code',
      }),
    });

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      error?: string;
    };

    if (!tokenRes.ok || !tokenData.access_token) {
      console.error('Google token exchange failed:', tokenData);
      return res.redirect(`${env.FRONTEND_URL}/login?error=google_token_failed`);
    }

    // 2. Fetch Google user profile
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    const profile = (await profileRes.json()) as {
      id: string;
      email: string;
      name?: string;
      picture?: string;
    };

    if (!profile.email) {
      return res.redirect(`${env.FRONTEND_URL}/login?error=google_no_email`);
    }

    const email = profile.email.toLowerCase();

    // 3. Upsert user in PostgreSQL (link existing email/password account if email matches)
    let user = await db.query.users.findFirst({
      where: or(eq(users.googleId, profile.id), eq(users.email, email)),
    });

    if (user) {
      const [updated] = await db
        .update(users)
        .set({
          googleId: profile.id,
          name: user.name || profile.name || email.split('@')[0],
          avatarUrl: profile.picture || user.avatarUrl,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id))
        .returning();
      user = updated;
    } else {
      const [created] = await db
        .insert(users)
        .values({
          name: profile.name || email.split('@')[0],
          email,
          googleId: profile.id,
          avatarUrl: profile.picture || null,
        })
        .returning();
      user = created;
    }

    const token = signToken({ userId: user.id, email: user.email });
    setAuthCookie(res, token);

    // Redirect back to React app with token (works reliably even across Vercel + Render domains)
    res.redirect(`${env.FRONTEND_URL}/auth/callback?token=${encodeURIComponent(token)}`);
  } catch (err) {
    console.error('Google OAuth callback error:', err);
    res.redirect(`${env.FRONTEND_URL}/login?error=google_server_error`);
  }
});