/**
 * Feedback from staff during the pilot (docs/TODO.md section 2): any signed-in user sends a problem, something
 * confusing or a wish from any screen; an admin reads the list and marks each item seen or done.
 */
import express from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { feedback } from '../db/schema.ts';
import { ah, makeId } from '../db/util.ts';
import { WindowCounter } from '../middleware/rateLimit.ts';
import { audit } from '../audit.ts';
import { requirePermission } from '../security.ts';
import type { FeedbackItem, UserRole } from '../../shared/types.ts';

const sendSchema = z
  .object({
    kind: z.enum(['PROBLEM', 'CONFUSING', 'WISH']),
    message: z.string().trim().min(3).max(2000),
    page: z.string().trim().max(40).default(''),
  })
  .strict();

const statusSchema = z.object({ status: z.enum(['NEW', 'SEEN', 'DONE']) }).strict();

function toItem(row: typeof feedback.$inferSelect): FeedbackItem {
  const { orgId: _o, seq: _s, statusChangedBy: _b, ...rest } = row;
  return { ...rest, role: rest.role as UserRole };
}

export function createFeedbackRouter() {
  const router = express.Router();
  // Generous for real use, but stops a stuck button or script from filling the table.
  const perUser = new WindowCounter(30, 60 * 60_000);

  router.post(
    '/feedback',
    ah(async (req, res) => {
      const parsed = sendSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Write at least a few words.', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      if (perUser.hit(user.id)) {
        res.status(429).json({ error: 'Too much feedback in one hour; please try again later.' });
        return;
      }
      const [row] = await getDb()
        .insert(feedback)
        .values({
          id: makeId('fb'), orgId: user.orgId, branchId: user.branchId, userId: user.id, userName: user.nameBn || user.name,
          role: user.role, kind: parsed.data.kind, message: parsed.data.message, page: parsed.data.page,
        })
        .returning();
      res.status(201).json({ feedback: toItem(row) });
    }),
  );

  router.get(
    '/feedback',
    requirePermission('feedback:review'),
    ah(async (req, res) => {
      const user = req.authUser!;
      const rows = await getDb().select().from(feedback).where(eq(feedback.orgId, user.orgId)).orderBy(desc(feedback.seq)).limit(1000);
      res.json({ feedback: rows.map(toItem) });
    }),
  );

  router.patch(
    '/feedback/:id',
    requirePermission('feedback:review'),
    ah(async (req, res) => {
      const parsed = statusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Send { status: NEW | SEEN | DONE }' });
        return;
      }
      const user = req.authUser!;
      const row = await getDb().transaction(async (tx) => {
        const [r] = await tx
          .update(feedback)
          .set({ status: parsed.data.status, statusChangedAt: new Date().toISOString(), statusChangedBy: user.id })
          .where(and(eq(feedback.id, req.params.id), eq(feedback.orgId, user.orgId)))
          .returning();
        if (r) await audit(req, 'feedback.status', 'feedback', r.id, { status: r.status }, { ex: tx });
        return r;
      });
      if (!row) {
        res.status(404).json({ error: 'Feedback not found' });
        return;
      }
      res.json({ feedback: toItem(row) });
    }),
  );

  return router;
}
