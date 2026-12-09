import { createHash } from 'node:crypto';
import type express from 'express';
import { eq, lt } from 'drizzle-orm';
import { getDb } from '../db/client.ts';
import { idempotencyKeys } from '../db/schema.ts';
import { log } from '../logger.ts';

const TTL_MS = 24 * 60 * 60 * 1000;
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Money-moving endpoints require an `Idempotency-Key` header. Keys are stored in the
 * database so duplicates are caught across restarts and across server instances:
 * a repeat replays the first successful response, a concurrent duplicate gets 409, and the
 * same key with a different body gets 422 (it would otherwise look posted when it was not).
 */
export function requireIdempotency(req: express.Request, res: express.Response, next: express.NextFunction) {
  const key = req.get('Idempotency-Key') || '';
  if (!KEY_RE.test(key)) {
    res.status(400).json({ error: 'A valid Idempotency-Key header is required for this operation.' });
    return;
  }
  const scopedKey = `${req.authUser!.id}:${req.method}:${req.baseUrl}${req.path}:${key}`;
  const requestHash = createHash('sha256').update(JSON.stringify(req.body ?? null)).digest('hex');
  const db = getDb();

  (async () => {
    const inserted = await db.insert(idempotencyKeys).values({ scopedKey, requestHash }).onConflictDoNothing().returning({ k: idempotencyKeys.scopedKey });
    if (inserted.length === 0) {
      const [existing] = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.scopedKey, scopedKey));
      if (existing?.requestHash && existing.requestHash !== requestHash) {
        res.status(422).json({ error: 'This Idempotency-Key was already used for a different request.' });
        return;
      }
      if (!existing || existing.status === null) {
        res.status(409).json({ error: 'This request is already being processed.' });
        return;
      }
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.status).json(existing.body);
      return;
    }

    let settled = false;
    const originalJson = res.json.bind(res);
    // Persist the outcome before the response is sent so an immediate retry sees it.
    res.json = (body: unknown) => {
      settled = true;
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      const write = ok
        ? db.update(idempotencyKeys).set({ status: res.statusCode, body }).where(eq(idempotencyKeys.scopedKey, scopedKey))
        : db.delete(idempotencyKeys).where(eq(idempotencyKeys.scopedKey, scopedKey)); // errors can be corrected and retried
      write
        .catch((err) => log.error('idempotency.write_failed', { err: String(err) }))
        .finally(() => originalJson(body));
      return res;
    };
    res.on('close', () => {
      if (!settled) db.delete(idempotencyKeys).where(eq(idempotencyKeys.scopedKey, scopedKey)).catch(() => undefined);
    });
    next();
  })().catch(next);
}

export async function sweepIdempotencyKeys(): Promise<void> {
  await getDb().delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, new Date(Date.now() - TTL_MS)));
}
