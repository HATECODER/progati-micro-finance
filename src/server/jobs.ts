import { and, ne, sql } from 'drizzle-orm';
import { getDb } from './db/client.ts';
import { loans } from './db/schema.ts';
import { sweepSessions } from './middleware/auth.ts';
import { sweepIdempotencyKeys } from './middleware/idempotency.ts';
import { log } from './logger.ts';
import { processSmsOutbox, queueRepaymentReminders } from './sms/index.ts';
import { todayIso } from './security.ts';
import { openLoan } from './db/repo.ts';

/**
 * Re-classify open loans as OVERDUE / ACTIVE for today's date. `next_due_date` always holds the
 * due date of the earliest unsettled installment, so this is a single set-based UPDATE.
 */
export async function refreshOverdueStatuses(today = todayIso()): Promise<number> {
  const target = sql`(CASE WHEN ${loans.nextDueDate} < ${today} THEN 'OVERDUE' ELSE 'ACTIVE' END)`;
  const changed = await getDb()
    .update(loans)
    .set({ status: sql`${target}` as unknown as 'ACTIVE' })
    .where(and(openLoan(), sql`${loans.status} <> ${target}`))
    .returning({ id: loans.id });
  return changed.length;
}

async function runSafely(name: string, fn: () => Promise<unknown>) {
  const started = Date.now();
  try {
    const result = await fn();
    log.info('job.done', { job: name, ms: Date.now() - started, result: typeof result === 'number' ? result : undefined });
  } catch (err) {
    log.error('job.failed', { job: name, err: String(err) });
  }
}

/**
 * Background maintenance: overdue/PAR status refresh (hourly, so the daily rollover is picked
 * up promptly) and cleanup of expired sessions and idempotency keys.
 * In a multi-instance deployment run these from one instance or an external scheduler.
 */
export function startJobs(): () => void {
  const timers = [
    setInterval(() => runSafely('overdue.refresh', () => refreshOverdueStatuses()), 60 * 60_000),
    setInterval(() => runSafely('sessions.sweep', () => sweepSessions()), 10 * 60_000),
    setInterval(() => runSafely('idempotency.sweep', () => sweepIdempotencyKeys()), 60 * 60_000),
    setInterval(() => runSafely('sms.reminders', () => queueRepaymentReminders()), 60 * 60_000),
    setInterval(() => void processSmsOutbox().catch((err) => log.error('job.failed', { job: 'sms.send', err: String(err) })), 30_000),
  ];
  for (const t of timers) t.unref();
  void runSafely('overdue.refresh', () => refreshOverdueStatuses()).then(() => runSafely('sms.reminders', () => queueRepaymentReminders()));
  return () => timers.forEach(clearInterval);
}
