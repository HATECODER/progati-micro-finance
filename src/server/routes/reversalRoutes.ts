import express from 'express';
import { desc } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { reversals } from '../db/schema.ts';
import { ah, scopeWhere } from '../db/util.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { presentReversal, previewReversal, reverseEntry } from '../services/reversals.ts';
import { findMember } from '../db/repo.ts';
import { presentMember, requirePermission } from '../security.ts';

const referenceNo = z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9-]+$/, 'Invalid reference number');

const reverseSchema = z
  .object({
    referenceNo,
    reason: z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(500),
  })
  .strict();

export function createReversalRouter() {
  const router = express.Router();

  router.get(
    '/reversals',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const rows = await getDb().select().from(reversals).where(scopeWhere(req.authUser!, reversals)).orderBy(desc(reversals.createdSeq)).limit(500);
      res.json({ reversals: rows.map(presentReversal) });
    }),
  );

  /** What reversing this reference would do, and anything that blocks it, without changing anything. */
  router.get(
    '/reversals/preview',
    requirePermission('txn:reverse'),
    ah(async (req, res) => {
      const parsed = referenceNo.safeParse(req.query.referenceNo);
      if (!parsed.success) {
        res.status(400).json({ error: 'Give a receipt or voucher number.' });
        return;
      }
      const preview = await getDb().transaction((tx) => previewReversal(tx, req.authUser!, parsed.data));
      res.json({ preview });
    }),
  );

  router.post(
    '/reversals',
    requirePermission('txn:reverse'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = reverseSchema.safeParse(req.body);
      if (!parsed.success) {
        const first = parsed.error.issues[0]?.message;
        res.status(400).json({ error: first || 'Invalid reversal', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const result = await db.transaction((tx) => reverseEntry(tx, req, user, parsed.data.referenceNo, parsed.data.reason));
      const member = result.reversal.memberId ? await findMember(db, result.reversal.memberId) : null;
      res.status(201).json({ ...result, member: member && presentMember(member, user) });
    }),
  );

  return router;
}
