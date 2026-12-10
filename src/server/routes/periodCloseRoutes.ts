import express from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Executor } from '../db/client.ts';
import { branchDayCloses, branches, fiscalYearCloses, monthCloses } from '../db/schema.ts';
import { ah, HttpError, isUniqueViolation, makeId, scopeWhere } from '../db/util.ts';
import { incomeStatement, postJournal, trialBalance, YEAR_CLOSE_SOURCE } from '../accounting.ts';
import { audit } from '../audit.ts';
import { addDays } from '../finance.ts';
import { branchCash, latestDayClose, latestMonthClose, lockDateFor } from '../periods.ts';
import { fiscalEndYearOf, fiscalStartMonth, fiscalYear, fiscalYearFacts } from '../fiscalYear.ts';
import { inScope, requirePermission, todayIso } from '../security.ts';
import type { AuthUser, BranchCloseStatus, DayClose, DayClosePreview, FiscalYearClose, FiscalYearSnapshot, MonthClose, MonthClosePreview, MonthCloseSnapshot } from '../../shared/types.ts';

/** A non-zero cash difference must be explained with at least this many characters (mirrors the DB check). */
export const DIFFERENCE_NOTE_MIN = 10;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a YYYY-MM-DD date').refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'Invalid date');
const monthStr = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a YYYY-MM month');
const id = z.string().min(1).max(64);

const closeDaySchema = z
  .object({
    branchId: id,
    closeDate: isoDate,
    countedCash: z.number().int().min(0).max(1_000_000_000),
    note: z.string().trim().max(500).optional(),
  })
  .strict();
const reopenSchema = z.object({ reason: z.string().trim().min(5, 'Give a reason (at least 5 characters).').max(500) }).strict();
const closeMonthSchema = z.object({ month: monthStr }).strict();
const endYear = z.coerce.number().int().min(2000).max(2100);
const closeYearSchema = z.object({ endYear: z.number().int().min(2000).max(2100) }).strict();

/** Last calendar day of a YYYY-MM month. */
export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

function presentDayClose(r: typeof branchDayCloses.$inferSelect): DayClose {
  return {
    id: r.id,
    branchId: r.branchId,
    fromDate: r.fromDate,
    closeDate: r.closeDate,
    systemCash: r.systemCash,
    countedCash: r.countedCash,
    difference: r.difference,
    note: r.note,
    status: r.status,
    closedByName: r.closedByName,
    closedAt: r.closedAt.toISOString(),
    reopenedByName: r.reopenedByName,
    reopenedAt: r.reopenedAt ? r.reopenedAt.toISOString() : null,
    reopenReason: r.reopenReason,
  };
}

function presentYearClose(r: typeof fiscalYearCloses.$inferSelect): FiscalYearClose {
  return { id: r.id, label: r.label, startDate: r.startDate, endDate: r.endDate, closedByName: r.closedByName, closedAt: r.closedAt.toISOString(), snapshot: r.snapshot as FiscalYearSnapshot };
}

function presentMonthClose(r: typeof monthCloses.$inferSelect): MonthClose {
  return { id: r.id, month: r.month, endDate: r.endDate, closedByName: r.closedByName, closedAt: r.closedAt.toISOString(), snapshot: r.snapshot as MonthCloseSnapshot };
}

async function branchInOrg(ex: Executor, user: AuthUser, branchId: string, lock?: 'update') {
  const q = ex.select().from(branches).where(and(eq(branches.id, branchId), eq(branches.orgId, user.orgId)));
  const [branch] = lock ? await q.for(lock) : await q;
  if (!branch || !inScope(user, { orgId: branch.orgId, branchId: branch.id })) throw new HttpError(404, 'Branch not found');
  return branch;
}

/** Everything that decides a day close, computed the same way for the preview and the close itself. */
async function dayCloseFacts(ex: Executor, user: AuthUser, branchId: string, closeDate: string): Promise<DayClosePreview> {
  const blockers: string[] = [];
  const today = todayIso();
  if (closeDate > today) blockers.push(`${closeDate} has not happened yet.`);
  const [prev, lock] = await Promise.all([latestDayClose(ex, branchId), lockDateFor(ex, user.orgId, branchId)]);
  if (lock && closeDate <= lock) blockers.push(`This branch is already closed through ${lock}.`);
  const fromDate = prev ? addDays(prev.closeDate, 1) : null;
  const cash = await branchCash(ex, user.orgId, branchId, closeDate, prev?.closeDate ?? null);
  return { branchId, fromDate, closeDate, systemCash: cash.balance, inflow: cash.inflow, outflow: cash.outflow, entries: cash.entries, blockers };
}

async function monthSnapshot(ex: Executor, user: AuthUser, month: string, endDate: string): Promise<MonthCloseSnapshot> {
  const tb = await trialBalance(ex, user, endDate);
  const is = await incomeStatement(ex, user, `${month}-01`, endDate);
  const orgBranches = await ex.select({ id: branches.id }).from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.id);
  const branchCashRows = [];
  for (const b of orgBranches) branchCashRows.push({ branchId: b.id, cash: (await branchCash(ex, user.orgId, b.id, endDate)).balance });
  return {
    trialBalance: { totalDebit: tb.totalDebit, totalCredit: tb.totalCredit, balanced: tb.balanced },
    incomeStatement: { totalIncome: is.totalIncome, totalExpenses: is.totalExpenses, netSurplus: is.netSurplus },
    branchCash: branchCashRows,
  };
}

async function monthCloseFacts(ex: Executor, user: AuthUser, month: string): Promise<MonthClosePreview> {
  const endDate = monthEnd(month);
  const blockers: string[] = [];
  if (endDate >= todayIso()) blockers.push(`${month} has not ended yet.`);
  const prev = await latestMonthClose(ex, user.orgId);
  if (prev && month <= prev.month) blockers.push(`${prev.month} is already closed; ${month} is not after it.`);
  else if (prev && month !== nextMonth(prev.month)) blockers.push(`Close ${nextMonth(prev.month)} first: months close in order.`);
  const orgBranches = await ex.select().from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.name);
  for (const b of orgBranches) {
    const last = await latestDayClose(ex, b.id);
    if (!last) blockers.push(`${b.name} has never been day-closed; close every day up to ${endDate} first.`);
    else if (last.closeDate < endDate) blockers.push(`${b.name} is day-closed only through ${last.closeDate}; close every day up to ${endDate} first.`);
  }
  const snapshot = await monthSnapshot(ex, user, month, endDate);
  if (!snapshot.trialBalance.balanced) blockers.push('The trial balance does not balance.');
  return { month, endDate, blockers, snapshot };
}

function badRequest(res: express.Response, error: z.ZodError, fallback: string) {
  res.status(400).json({ error: error.issues[0]?.message || fallback, details: error.flatten() });
}

export function createPeriodCloseRouter() {
  const router = express.Router();

  /** Close status per branch, the day-close history and the month closes. */
  router.get(
    '/period-closes',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const visible = (await db.select().from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.name)).filter((b) => inScope(user, { orgId: b.orgId, branchId: b.id }));
      const status: BranchCloseStatus[] = [];
      for (const b of visible) {
        const [day, lock] = await Promise.all([latestDayClose(db, b.id), lockDateFor(db, user.orgId, b.id)]);
        status.push({ branchId: b.id, branchName: b.name, branchNameBn: b.nameBn, closedThrough: day?.closeDate ?? null, lockDate: lock });
      }
      const days = await db.select().from(branchDayCloses).where(scopeWhere(user, branchDayCloses)).orderBy(desc(branchDayCloses.createdSeq)).limit(200);
      const months = await db.select().from(monthCloses).where(eq(monthCloses.orgId, user.orgId)).orderBy(desc(monthCloses.month)).limit(60);
      const years = await db.select().from(fiscalYearCloses).where(eq(fiscalYearCloses.orgId, user.orgId)).orderBy(desc(fiscalYearCloses.endDate)).limit(20);
      // The next fiscal year to close: after the last one closed, else the last one that has ended.
      const startMonth = await fiscalStartMonth(db, user.orgId);
      const today = todayIso();
      const lastEnded = fiscalEndYearOf(startMonth, today) - 1;
      const nextFiscalEndYear = years[0] ? fiscalEndYearOf(startMonth, years[0].endDate) + 1 : lastEnded;
      res.json({
        today,
        fiscalYearStartMonth: startMonth,
        nextFiscalYear: { endYear: nextFiscalEndYear, ...fiscalYear(startMonth, nextFiscalEndYear) },
        branches: status,
        dayCloses: days.map(presentDayClose),
        monthCloses: months.map(presentMonthClose),
        yearCloses: years.map(presentYearClose),
      });
    }),
  );

  router.get(
    '/period-closes/day/preview',
    requirePermission('period:closeDay'),
    ah(async (req, res) => {
      const parsed = z.object({ branchId: id, date: isoDate }).safeParse(req.query);
      if (!parsed.success) return badRequest(res, parsed.error, 'Give a branch and a date.');
      const user = req.authUser!;
      const db = getDb();
      await branchInOrg(db, user, parsed.data.branchId);
      res.json({ preview: await dayCloseFacts(db, user, parsed.data.branchId, parsed.data.date) });
    }),
  );

  router.post(
    '/period-closes/day',
    requirePermission('period:closeDay'),
    ah(async (req, res) => {
      const parsed = closeDaySchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error, 'Invalid day close');
      const user = req.authUser!;
      const { branchId, closeDate, countedCash } = parsed.data;
      const note = parsed.data.note || null;
      try {
        const row = await getDb().transaction(async (tx) => {
          // Exclusive lock: waits for in-flight postings (they hold a share lock) and keeps new ones out until we commit.
          await branchInOrg(tx, user, branchId, 'update');
          const facts = await dayCloseFacts(tx, user, branchId, closeDate);
          if (facts.blockers.length) throw new HttpError(409, facts.blockers[0]);
          const difference = countedCash - facts.systemCash;
          if (difference !== 0 && (note?.length ?? 0) < DIFFERENCE_NOTE_MIN) {
            throw new HttpError(400, `The counted cash is ${difference > 0 ? 'over' : 'short'} by ${Math.abs(difference)}. Explain the difference (at least ${DIFFERENCE_NOTE_MIN} characters).`);
          }
          const [inserted] = await tx
            .insert(branchDayCloses)
            .values({
              id: makeId('dcl'),
              orgId: user.orgId,
              branchId,
              fromDate: facts.fromDate,
              closeDate,
              systemCash: facts.systemCash,
              countedCash,
              difference,
              note,
              status: 'CLOSED',
              closedById: user.id,
              closedByName: user.name,
            })
            .returning();
          await audit(req, 'period.day_close', 'branch_day_close', inserted.id, { branchId, fromDate: facts.fromDate, closeDate, systemCash: facts.systemCash, countedCash, difference, note }, { ex: tx });
          return inserted;
        });
        res.status(201).json({ dayClose: presentDayClose(row) });
      } catch (err) {
        if (isUniqueViolation(err)) throw new HttpError(409, 'This day is already closed for the branch.');
        throw err;
      }
    }),
  );

  /** Undo the latest day close of a branch so corrections can be posted into it. */
  router.post(
    '/period-closes/day/:id/reopen',
    requirePermission('period:reopenDay'),
    ah(async (req, res) => {
      const parsed = reopenSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error, 'Invalid reopen');
      const user = req.authUser!;
      const row = await getDb().transaction(async (tx) => {
        const [close] = await tx.select().from(branchDayCloses).where(and(eq(branchDayCloses.id, req.params.id), eq(branchDayCloses.orgId, user.orgId)));
        if (!close || !inScope(user, close)) throw new HttpError(404, 'Day close not found');
        await branchInOrg(tx, user, close.branchId, 'update');
        if (close.status !== 'CLOSED') throw new HttpError(409, 'This day close was already reopened.');
        const latest = await latestDayClose(tx, close.branchId);
        if (latest?.id !== close.id) throw new HttpError(409, `Only the latest close can be reopened (${latest?.closeDate}). Reopen later days first.`);
        const month = await latestMonthClose(tx, user.orgId);
        if (month && close.closeDate <= month.endDate) throw new HttpError(409, `${month.month} is month-closed; days inside it cannot be reopened.`);
        const [updated] = await tx
          .update(branchDayCloses)
          .set({ status: 'REOPENED', reopenedById: user.id, reopenedByName: user.name, reopenedAt: new Date(), reopenReason: parsed.data.reason })
          .where(and(eq(branchDayCloses.id, close.id), eq(branchDayCloses.status, 'CLOSED')))
          .returning();
        await audit(req, 'period.day_reopen', 'branch_day_close', close.id, { branchId: close.branchId, closeDate: close.closeDate, reason: parsed.data.reason }, { ex: tx });
        return updated;
      });
      res.json({ dayClose: presentDayClose(row) });
    }),
  );

  router.get(
    '/period-closes/month/preview',
    requirePermission('period:closeMonth'),
    ah(async (req, res) => {
      const parsed = monthStr.safeParse(req.query.month);
      if (!parsed.success) return badRequest(res, parsed.error, 'Give a YYYY-MM month.');
      res.json({ preview: await monthCloseFacts(getDb(), req.authUser!, parsed.data) });
    }),
  );

  router.post(
    '/period-closes/month',
    requirePermission('period:closeMonth'),
    ah(async (req, res) => {
      const parsed = closeMonthSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error, 'Invalid month close');
      const user = req.authUser!;
      try {
        const row = await getDb().transaction(async (tx) => {
          // Lock every branch: no posting, day close or reopen can run while the month is being closed.
          await tx.select({ id: branches.id }).from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.id).for('update');
          const facts = await monthCloseFacts(tx, user, parsed.data.month);
          if (facts.blockers.length) throw new HttpError(409, facts.blockers[0]);
          const [inserted] = await tx
            .insert(monthCloses)
            .values({ id: makeId('mcl'), orgId: user.orgId, month: facts.month, endDate: facts.endDate, closedById: user.id, closedByName: user.name, snapshot: facts.snapshot })
            .returning();
          await audit(req, 'period.month_close', 'month_close', inserted.id, { month: facts.month, endDate: facts.endDate, ...facts.snapshot.incomeStatement }, { ex: tx });
          return inserted;
        });
        res.status(201).json({ monthClose: presentMonthClose(row) });
      } catch (err) {
        if (isUniqueViolation(err)) throw new HttpError(409, 'This month is already closed.');
        throw err;
      }
    }),
  );

  router.get(
    '/period-closes/year/preview',
    requirePermission('period:closeYear'),
    ah(async (req, res) => {
      const parsed = endYear.safeParse(req.query.endYear);
      if (!parsed.success) return badRequest(res, parsed.error, 'Give the year the fiscal year ends in.');
      const { journals: _j, ...preview } = await fiscalYearFacts(getDb(), req.authUser!, parsed.data);
      res.json({ preview });
    }),
  );

  /** Carry every branch's income and expenses for the year into Accumulated Surplus. Final. */
  router.post(
    '/period-closes/year',
    requirePermission('period:closeYear'),
    ah(async (req, res) => {
      const parsed = closeYearSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, parsed.error, 'Invalid fiscal year close');
      const user = req.authUser!;
      try {
        const row = await getDb().transaction(async (tx) => {
          await tx.select({ id: branches.id }).from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.id).for('update');
          const facts = await fiscalYearFacts(tx, user, parsed.data.endYear);
          if (facts.blockers.length) throw new HttpError(409, facts.blockers[0]);
          const id = makeId('fyc');
          // The close row first: the database accepts closing entries into a closed month only when it exists.
          const [inserted] = await tx
            .insert(fiscalYearCloses)
            .values({ id, orgId: user.orgId, label: facts.label, startDate: facts.startDate, endDate: facts.endDate, closedById: user.id, closedByName: user.name, snapshot: facts.snapshot })
            .returning();
          for (const j of facts.journals) {
            await postJournal(tx, {
              orgId: user.orgId, branchId: j.branchId, entryDate: facts.endDate, referenceNo: `FYC-${facts.label}`,
              description: `Fiscal year ${facts.label} closing entry`, sourceType: YEAR_CLOSE_SOURCE, sourceId: id, createdBy: user.id,
              lines: j.lines, closingEntry: true,
            });
          }
          await audit(req, 'period.year_close', 'fiscal_year_close', id, { label: facts.label, endDate: facts.endDate, ...facts.snapshot, branches: facts.snapshot.branches.length }, { ex: tx });
          return inserted;
        });
        res.status(201).json({ yearClose: presentYearClose(row) });
      } catch (err) {
        if (isUniqueViolation(err)) throw new HttpError(409, 'This fiscal year is already closed.');
        throw err;
      }
    }),
  );

  return router;
}
