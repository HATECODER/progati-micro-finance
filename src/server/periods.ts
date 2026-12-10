import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import type { Executor } from './db/client.ts';
import { branchDayCloses, branches, journalEntries, journalLines, monthCloses } from './db/schema.ts';
import { HttpError } from './db/util.ts';

/** Latest CLOSED day close of a branch, if any. */
export async function latestDayClose(ex: Executor, branchId: string) {
  const [row] = await ex
    .select()
    .from(branchDayCloses)
    .where(and(eq(branchDayCloses.branchId, branchId), eq(branchDayCloses.status, 'CLOSED')))
    .orderBy(desc(branchDayCloses.closeDate))
    .limit(1);
  return row;
}

/** Latest month close of an organization, if any. */
export async function latestMonthClose(ex: Executor, orgId: string) {
  const [row] = await ex.select().from(monthCloses).where(eq(monthCloses.orgId, orgId)).orderBy(desc(monthCloses.endDate)).limit(1);
  return row;
}

/** The last date that can no longer be posted to for this branch (null = nothing closed yet). */
export async function lockDateFor(ex: Executor, orgId: string, branchId: string): Promise<string | null> {
  const [day, month] = await Promise.all([latestDayClose(ex, branchId), latestMonthClose(ex, orgId)]);
  const dates = [day?.closeDate, month?.endDate].filter((d): d is string => !!d);
  return dates.length ? dates.sort().at(-1)! : null;
}

/**
 * Refuse a posting dated on or before the branch's lock date. Takes a share lock on the branch row, so a
 * day close (which takes an exclusive lock) waits for in-flight postings and they wait for it: a posting
 * can never slip into a day after its cash was counted.
 */
export async function assertPeriodOpen(ex: Executor, orgId: string, branchId: string, entryDate: string): Promise<void> {
  await ex.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId)).for('share');
  const lock = await lockDateFor(ex, orgId, branchId);
  if (lock && entryDate <= lock) {
    throw new HttpError(409, `The books for this branch are closed through ${lock}. Post corrections in the current period (for example as a reversal).`);
  }
}

/** Cash in hand (account 1010) for a branch per the journal: balance as of `asOf`, and movements after `after`. */
export async function branchCash(ex: Executor, orgId: string, branchId: string, asOf: string, after?: string | null) {
  const cash = `${orgId}:1010`;
  const base = and(eq(journalEntries.orgId, orgId), eq(journalEntries.branchId, branchId), eq(journalLines.accountId, cash), lte(journalEntries.entryDate, asOf));
  const [total] = await ex
    .select({ v: sql<number>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}), 0)::int` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(base);
  const [moves] = await ex
    .select({
      inflow: sql<number>`coalesce(sum(${journalLines.debit}), 0)::int`,
      outflow: sql<number>`coalesce(sum(${journalLines.credit}), 0)::int`,
      entries: sql<number>`count(distinct ${journalEntries.id})::int`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(after ? and(base, gt(journalEntries.entryDate, after)) : base);
  return { balance: Number(total.v), inflow: Number(moves.inflow), outflow: Number(moves.outflow), entries: Number(moves.entries) };
}
