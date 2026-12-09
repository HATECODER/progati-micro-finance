import type express from 'express';
import type { Executor } from './db/client.ts';
import { getDb } from './db/client.ts';
import { auditLog } from './db/schema.ts';
import { makeId } from './db/util.ts';
import { clientIp } from './security.ts';
import { log } from './logger.ts';
import type { AuthUser } from '../shared/types.ts';

/**
 * Append to the audit trail. Pass `ex` (the open transaction) for money operations so
 * the audit row commits or rolls back together with the change it describes.
 */
export async function audit(
  req: express.Request,
  action: string,
  entityType: string,
  entityId?: string,
  details?: Record<string, unknown>,
  opts: { ex?: Executor; actor?: Pick<AuthUser, 'id' | 'orgId' | 'name'> } = {},
): Promise<void> {
  const user = opts.actor || req.authUser;
  const row = {
    id: makeId('aud'),
    orgId: user?.orgId || 'unknown',
    userId: user?.id || 'anonymous',
    userName: user?.name || 'anonymous',
    action,
    entityType,
    entityId,
    ip: clientIp(req),
    details,
  };
  if (opts.ex) {
    await opts.ex.insert(auditLog).values(row);
    return;
  }
  try {
    await getDb().insert(auditLog).values(row);
  } catch (err) {
    log.error('audit.write_failed', { action, err: String(err) });
  }
}
