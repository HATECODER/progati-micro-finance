import express from 'express';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { branches, users } from '../db/schema.ts';
import { toAuthUser, toStaffUser } from '../db/repo.ts';
import { ah, HttpError, isUniqueViolation, makeId } from '../db/util.ts';
import { revokeOtherSessions, revokeUserSessions } from '../middleware/auth.ts';
import { WindowCounter } from '../middleware/rateLimit.ts';
import { audit } from '../audit.ts';
import {
  canAssignRole,
  canManageUser,
  hashPassword,
  newTemporaryPassword,
  passwordProblem,
  PASSWORD_MAX_LENGTH,
  requirePermission,
  verifyPassword,
} from '../security.ts';
import type { AuthUser, UserRole } from '../../shared/types.ts';

const ROLES = ['ADMIN', 'BRANCH_MANAGER', 'FIELD_OFFICER', 'ACCOUNTANT'] as const;

const createUserSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    nameBn: z.string().trim().min(2).max(80),
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum(ROLES),
    branchId: z.string().min(1).max(64),
  })
  .strict();

const updateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    nameBn: z.string().trim().min(2).max(80),
    role: z.enum(ROLES),
    branchId: z.string().min(1).max(64),
    active: z.boolean(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    newPassword: z.string().min(1).max(PASSWORD_MAX_LENGTH + 1),
  })
  .strict();

type UserRow = typeof users.$inferSelect;

/** A branch the actor may place a user in: in their org, and their own branch unless ADMIN. */
async function assertAssignableBranch(actor: AuthUser, branchId: string): Promise<void> {
  const [branch] = await getDb().select().from(branches).where(eq(branches.id, branchId));
  if (!branch || branch.orgId !== actor.orgId || (actor.role !== 'ADMIN' && branch.id !== actor.branchId)) {
    throw new HttpError(400, 'Invalid branch for this organization');
  }
}

/**
 * Load a user the actor is allowed to manage. Users in another organization are reported as
 * not found, so ids cannot be probed across tenants.
 */
async function loadManageable(actor: AuthUser, id: string): Promise<UserRow> {
  const [row] = await getDb().select().from(users).where(eq(users.id, id));
  if (!row || row.orgId !== actor.orgId) throw new HttpError(404, 'User not found');
  if (!canManageUser(actor, row)) throw new HttpError(403, 'You do not have permission to manage this user.');
  return row;
}

export function createUserRouter(options: { rateLimits?: boolean } = {}) {
  const router = express.Router();
  const limitOn = options.rateLimits !== false;
  // Guessing the current password from a stolen session: 5 failures per user per 15 minutes.
  const changeFailures = new WindowCounter(5, 15 * 60_000);

  router.get(
    '/users',
    requirePermission('user:manage'),
    ah(async (req, res) => {
      const actor = req.authUser!;
      const where =
        actor.role === 'ADMIN'
          ? eq(users.orgId, actor.orgId)
          : and(eq(users.orgId, actor.orgId), eq(users.branchId, actor.branchId));
      const rows = await getDb().select().from(users).where(where).orderBy(asc(users.name));
      res.json({ users: rows.map((u) => toStaffUser(u, u.id !== actor.id && canManageUser(actor, u))) });
    }),
  );

  router.post(
    '/users',
    requirePermission('user:manage'),
    ah(async (req, res) => {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid user data', details: parsed.error.flatten() });
        return;
      }
      const actor = req.authUser!;
      const data = parsed.data;
      if (!canAssignRole(actor, data.role)) {
        res.status(403).json({ error: 'You cannot create a user with this role.' });
        return;
      }
      await assertAssignableBranch(actor, data.branchId);

      const temporaryPassword = newTemporaryPassword();
      try {
        const user = await getDb().transaction(async (tx) => {
          const [row] = await tx
            .insert(users)
            .values({
              id: makeId('usr'),
              orgId: actor.orgId,
              ...data,
              passwordHash: hashPassword(temporaryPassword),
              mustChangePassword: 1,
            })
            .returning();
          await audit(req, 'user.create', 'user', row.id, { email: row.email, role: row.role, branchId: row.branchId }, { ex: tx });
          return row;
        });
        // The temporary password is shown once, to the person who created the account. It is never stored or logged.
        res.status(201).json({ user: toStaffUser(user, true), temporaryPassword });
      } catch (err) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: 'This email address is already in use.' });
          return;
        }
        throw err;
      }
    }),
  );

  router.patch(
    '/users/:id',
    requirePermission('user:manage'),
    ah(async (req, res) => {
      const parsed = updateUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid user data', details: parsed.error.flatten() });
        return;
      }
      const actor = req.authUser!;
      const changes = parsed.data;
      const isSelf = req.params.id === actor.id;

      if (isSelf && (changes.role !== undefined || changes.branchId !== undefined || changes.active !== undefined)) {
        // Nobody may promote, move or deactivate themselves; another admin must do it.
        res.status(403).json({ error: 'You cannot change your own role, branch or status.' });
        return;
      }
      const target = isSelf ? (await getDb().select().from(users).where(eq(users.id, actor.id)))[0] : await loadManageable(actor, req.params.id);
      if (changes.role !== undefined && !canAssignRole(actor, changes.role)) {
        res.status(403).json({ error: 'You cannot assign this role.' });
        return;
      }
      if (changes.branchId !== undefined) await assertAssignableBranch(actor, changes.branchId);

      const nextRole: UserRole = changes.role ?? target.role;
      const nextActive = changes.active === undefined ? target.active === 1 : changes.active;
      const accessChanged =
        nextRole !== target.role || (changes.branchId !== undefined && changes.branchId !== target.branchId) || nextActive !== (target.active === 1);

      const updated = await getDb().transaction(async (tx) => {
        const removesAdmin = target.role === 'ADMIN' && target.active === 1 && (nextRole !== 'ADMIN' || !nextActive);
        if (removesAdmin) {
          // Lock every active admin row so two concurrent demotions cannot both pass this check.
          const admins = await tx
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.orgId, actor.orgId), eq(users.role, 'ADMIN'), eq(users.active, 1)))
            .for('update');
          if (admins.length <= 1) throw new HttpError(409, 'An organization must keep at least one active admin.');
        }
        const [row] = await tx
          .update(users)
          .set({
            ...(changes.name !== undefined && { name: changes.name }),
            ...(changes.nameBn !== undefined && { nameBn: changes.nameBn }),
            ...(changes.role !== undefined && { role: changes.role }),
            ...(changes.branchId !== undefined && { branchId: changes.branchId }),
            ...(changes.active !== undefined && { active: changes.active ? 1 : 0 }),
          })
          .where(eq(users.id, target.id))
          .returning();
        // Sessions carry no role of their own, but signing the user out makes the change take effect visibly
        // and ends any session of a deactivated account immediately.
        const revoked = accessChanged ? await revokeUserSessions(target.id, tx) : 0;
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        for (const key of Object.keys(changes) as Array<keyof typeof changes>) {
          const was = key === 'active' ? target.active === 1 : target[key];
          if (was !== changes[key]) {
            before[key] = was;
            after[key] = changes[key];
          }
        }
        await audit(req, 'user.update', 'user', target.id, { before, after, sessionsRevoked: revoked }, { ex: tx });
        return row;
      });
      res.json({ user: toStaffUser(updated, !isSelf) });
    }),
  );

  router.post(
    '/users/:id/reset-password',
    requirePermission('user:manage'),
    ah(async (req, res) => {
      const actor = req.authUser!;
      if (req.params.id === actor.id) {
        res.status(400).json({ error: 'Use "Change password" to change your own password.' });
        return;
      }
      const target = await loadManageable(actor, req.params.id);
      const temporaryPassword = newTemporaryPassword();
      await getDb().transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash: hashPassword(temporaryPassword), mustChangePassword: 1 })
          .where(eq(users.id, target.id));
        const revoked = await revokeUserSessions(target.id, tx);
        await audit(req, 'user.password_reset', 'user', target.id, { sessionsRevoked: revoked }, { ex: tx });
      });
      res.json({ temporaryPassword });
    }),
  );

  router.post(
    '/auth/change-password',
    ah(async (req, res) => {
      const actor = req.authUser!;
      if (limitOn && changeFailures.hit(actor.id, true)) {
        res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
        return;
      }
      const parsed = changePasswordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Current and new password are required.' });
        return;
      }
      const { currentPassword, newPassword } = parsed.data;
      const db = getDb();
      const [row] = await db.select().from(users).where(eq(users.id, actor.id));
      if (!row || !verifyPassword(currentPassword, row.passwordHash ?? undefined)) {
        if (limitOn) changeFailures.hit(actor.id);
        await audit(req, 'auth.password_change_failed', 'user', actor.id);
        res.status(400).json({ error: 'Your current password is incorrect.' });
        return;
      }
      const problem = passwordProblem(newPassword, { email: row.email, name: row.name });
      if (problem) {
        res.status(400).json({ error: problem });
        return;
      }
      if (newPassword === currentPassword) {
        res.status(400).json({ error: 'Choose a password different from your current one.' });
        return;
      }

      changeFailures.reset(actor.id);
      const updated = await db.transaction(async (tx) => {
        const [u] = await tx
          .update(users)
          .set({ passwordHash: hashPassword(newPassword), mustChangePassword: 0, passwordChangedAt: new Date() })
          .where(eq(users.id, actor.id))
          .returning();
        // Keep this session; sign out every other device, which may be where the old password leaked.
        const revoked = await revokeOtherSessions(actor.id, req.authToken!, tx);
        await audit(req, 'auth.password_changed', 'user', actor.id, { otherSessionsRevoked: revoked }, { ex: tx });
        return u;
      });
      res.json({ ok: true, user: toAuthUser(updated) });
    }),
  );

  return router;
}
