import crypto from 'node:crypto';
import type express from 'express';
import { and, asc, eq, lt, ne, or } from 'drizzle-orm';
import { getDb, type Executor } from '../db/client.ts';
import { sessions, users } from '../db/schema.ts';
import { toAuthUser } from '../db/repo.ts';
import { config } from '../security.ts';
import type { AuthUser } from '../../shared/types.ts';

export interface VerifiedTokenPayload {
  uid: string;
  email?: string;
  name?: string;
}

export type TokenVerifier = (token: string) => Promise<VerifiedTokenPayload | null>;

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      authToken?: string;
    }
  }
}

/** Only a hash of the bearer token is stored, so a database leak does not leak live sessions. */
export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** Don't write last_seen_at on every request. */
const TOUCH_INTERVAL_MS = 60_000;

export async function addSession(token: string, userId: string, ip: string): Promise<void> {
  const db = getDb();
  const now = new Date();
  const existing = await db
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(asc(sessions.createdAt));
  const excess = existing.length - (config.maxSessionsPerUser - 1);
  for (const s of existing.slice(0, Math.max(0, excess))) {
    await db.delete(sessions).where(eq(sessions.tokenHash, s.tokenHash));
  }
  await db.insert(sessions).values({ tokenHash: hashToken(token), userId, createdAt: now, lastSeenAt: now, ip });
}

export async function revokeSession(token: string): Promise<void> {
  await getDb().delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

/** Revoke every session of a user (logout-all, password change, role change). */
export async function revokeUserSessions(userId: string, ex: Executor = getDb()): Promise<number> {
  const rows = await ex.delete(sessions).where(eq(sessions.userId, userId)).returning({ t: sessions.tokenHash });
  return rows.length;
}

/** Revoke every session of a user except the one making the request (after a password change). */
export async function revokeOtherSessions(userId: string, keepToken: string, ex: Executor = getDb()): Promise<number> {
  const rows = await ex
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, hashToken(keepToken))))
    .returning({ t: sessions.tokenHash });
  return rows.length;
}

export async function sweepSessions(now = Date.now()): Promise<void> {
  await getDb()
    .delete(sessions)
    .where(
      or(
        lt(sessions.lastSeenAt, new Date(now - config.sessionIdleMs)),
        lt(sessions.createdAt, new Date(now - config.sessionMaxAgeMs)),
      ),
    );
}

/** Paths (relative to /api) a user with a temporary password may still use. */
const PASSWORD_CHANGE_ALLOWED = new Set(['/me', '/auth/change-password', '/auth/logout', '/auth/logout-all']);

/** A user signed in with a temporary password may do nothing but set their own password (or sign out). */
function passwordChangeGate(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.authUser?.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(req.path)) {
    res.status(403).json({ error: 'You must change your password before continuing.', code: 'PASSWORD_CHANGE_REQUIRED' });
    return;
  }
  next();
}

export function createAuthMiddleware(verifyToken?: TokenVerifier) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token || token.length > 512) {
        res.status(401).json({ error: 'Authentication required. Please sign in.' });
        return;
      }

      const db = getDb();
      const now = Date.now();
      const tokenHash = hashToken(token);
      const [row] = await db
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(eq(sessions.tokenHash, tokenHash), eq(users.active, 1)));

      if (row) {
        const { session, user } = row;
        const expired =
          now - session.lastSeenAt.getTime() > config.sessionIdleMs || now - session.createdAt.getTime() > config.sessionMaxAgeMs;
        if (expired) {
          await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
        } else {
          if (now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
            await db.update(sessions).set({ lastSeenAt: new Date(now) }).where(eq(sessions.tokenHash, tokenHash));
          }
          req.authUser = toAuthUser(user);
          req.authToken = token;
          passwordChangeGate(req, res, next);
          return;
        }
      }

      // Optional external identity provider (e.g. Firebase): must map to an existing, active
      // local user by email; org and role always come from the local record.
      if (verifyToken) {
        const verified = await verifyToken(token).catch(() => null);
        const email = verified?.email?.toLowerCase();
        if (email) {
          const [u] = await db.select().from(users).where(and(eq(users.email, email), eq(users.active, 1)));
          if (u) {
            req.authUser = toAuthUser(u);
            req.authToken = token;
            passwordChangeGate(req, res, next);
            return;
          }
        }
      }

      res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
    } catch (err) {
      next(err);
    }
  };
}
