import crypto from 'node:crypto';
import type express from 'express';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { Executor } from './client.ts';
import { counters } from './schema.ts';
import type { AuthUser } from '../../shared/types.ts';

export function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(8).toString('hex')}`;
}

/** Atomically increment and return the next per-organization sequence number. */
export async function nextSeq(ex: Executor, orgId: string, prefix: string): Promise<number> {
  const key = `${orgId}:${prefix}`;
  const [row] = await ex
    .insert(counters)
    .values({ key, value: 1 })
    .onConflictDoUpdate({ target: counters.key, set: { value: sql`${counters.value} + 1` } })
    .returning({ value: counters.value });
  return row.value;
}

export async function nextCode(ex: Executor, orgId: string, prefix: string, width = 5): Promise<string> {
  return `${prefix}-${String(await nextSeq(ex, orgId, prefix)).padStart(width, '0')}`;
}

/** WHERE clause limiting rows to the user's tenant, and to their branch unless ADMIN. */
export function scopeWhere(user: AuthUser, t: { orgId: PgColumn; branchId: PgColumn }): SQL {
  return user.role === 'ADMIN'
    ? eq(t.orgId, user.orgId)
    : (and(eq(t.orgId, user.orgId), eq(t.branchId, user.branchId)) as SQL);
}

export function pgErrorCode(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code ?? e?.cause?.code;
}

export const isUniqueViolation = (err: unknown) => pgErrorCode(err) === '23505';

/** Express 4 does not forward async rejections; wrap async handlers with this. */
export function ah(
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<unknown>,
): express.RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

/** A domain error that maps to an HTTP status (thrown inside transactions to roll back). */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
