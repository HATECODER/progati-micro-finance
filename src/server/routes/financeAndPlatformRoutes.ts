import express from 'express';
import { and, desc, eq, gte, ilike, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { branches, ledgerEntries, loans, members, samities, savingsTransactions } from '../db/schema.ts';
import { findMember, notCancelled } from '../db/repo.ts';
import { ah, nextCode, scopeWhere } from '../db/util.ts';
import { directionOf, recordCashMovements } from '../accounting.ts';
import { audit } from '../audit.ts';
import { addDays, monthBuckets } from '../finance.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { postSavings } from '../services/payments.ts';
import { reversalLinks } from '../services/reversals.ts';
import { config, isValidIsoDate, presentMember, requirePermission, todayIso } from '../security.ts';
import type { DashboardSummary, LedgerCategory } from '../../shared/types.ts';

const savingsTxSchema = z.object({
  memberId: z.string().min(1).max(64),
  type: z.enum(['DEPOSIT', 'WITHDRAWAL']),
  amount: z.number().int().positive().max(1000000),
  note: z.string().trim().max(200).optional(),
});

const ledgerEntrySchema = z.object({
  branchId: z.string().min(1).max(64),
  direction: z.enum(['INFLOW', 'OUTFLOW']).optional(),
  category: z.enum(['OPERATING_EXPENSE', 'OTHER_INCOME']),
  description: z.string().trim().min(3).max(200),
  amount: z.number().int().positive().max(10000000),
  entryDate: z.string().max(10).optional(),
});

const LEDGER_CATEGORIES: LedgerCategory[] = [
  'LOAN_DISBURSEMENT', 'LOAN_REPAYMENT_PRINCIPAL', 'SERVICE_CHARGE_INCOME', 'SAVINGS_DEPOSIT', 'SAVINGS_WITHDRAWAL', 'OPERATING_EXPENSE', 'OTHER_INCOME',
];

const listLimit = (v: unknown) => Math.min(1000, Math.max(1, Number(v) || 500));
const likeTerm = (q: string) => `%${q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
const int = (v: unknown) => Number(v ?? 0);

export function createFinanceAndPlatformRouter() {
  const router = express.Router();

  router.get(
    '/dashboard',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const today = todayIso();

      const [m] = await db
        .select({
          total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${members.status} = 'ACTIVE')::int`,
          savings: sql<number>`coalesce(sum(${members.savingsBalance}), 0)::int`,
        })
        .from(members)
        .where(scopeWhere(user, members));

      const [l] = await db
        .select({
          active: sql<number>`count(*) filter (where ${loans.status} in ('ACTIVE', 'OVERDUE'))::int`,
          overdue: sql<number>`count(*) filter (where ${loans.status} = 'OVERDUE')::int`,
          disbursed: sql<number>`coalesce(sum(${loans.principalAmount}), 0)::int`,
          outstanding: sql<number>`coalesce(sum(${loans.totalPayable} - ${loans.paidAmount}), 0)::int`,
          overdueAmount: sql<number>`coalesce(sum(${loans.totalPayable} - ${loans.paidAmount}) filter (where ${loans.status} = 'OVERDUE'), 0)::int`,
          payable: sql<number>`coalesce(sum(${loans.totalPayable}), 0)::int`,
          paid: sql<number>`coalesce(sum(${loans.paidAmount}), 0)::int`,
        })
        .from(loans)
        .where(and(scopeWhere(user, loans), notCancelled()));

      const [c] = await db
        .select({ v: sql<number>`coalesce(sum(${ledgerEntries.amount}), 0)::int` })
        .from(ledgerEntries)
        .where(
          and(
            scopeWhere(user, ledgerEntries),
            eq(ledgerEntries.entryDate, today),
            or(
              eq(ledgerEntries.category, 'LOAN_REPAYMENT_PRINCIPAL'),
              eq(ledgerEntries.category, 'SERVICE_CHARGE_INCOME'),
              eq(ledgerEntries.category, 'SAVINGS_DEPOSIT'),
            ),
          ),
        );

      const samityRows = await db.select().from(samities).where(scopeWhere(user, samities)).orderBy(samities.code);
      const memberBySamity = await db
        .select({ samityId: members.samityId, n: sql<number>`count(*)::int`, savings: sql<number>`coalesce(sum(${members.savingsBalance}),0)::int` })
        .from(members)
        .where(scopeWhere(user, members))
        .groupBy(members.samityId);
      const loanBySamity = await db
        .select({
          samityId: loans.samityId,
          outstanding: sql<number>`coalesce(sum(${loans.totalPayable} - ${loans.paidAmount}),0)::int`,
          overdue: sql<number>`count(*) filter (where ${loans.status} = 'OVERDUE')::int`,
        })
        .from(loans)
        .where(and(scopeWhere(user, loans), notCancelled()))
        .groupBy(loans.samityId);
      const mb = new Map(memberBySamity.map((r) => [r.samityId, r]));
      const lb = new Map(loanBySamity.map((r) => [r.samityId, r]));

      const buckets = monthBuckets(6);
      const series = await db
        .select({
          month: sql<string>`to_char(${ledgerEntries.entryDate}, 'YYYY-MM')`,
          category: ledgerEntries.category,
          total: sql<number>`sum(${ledgerEntries.amount})::int`,
        })
        .from(ledgerEntries)
        .where(and(scopeWhere(user, ledgerEntries), gte(ledgerEntries.entryDate, `${buckets[0].key}-01`)))
        .groupBy(sql`1`, ledgerEntries.category);
      const monthlySeries = buckets.map((b) => {
        const rows = series.filter((s) => s.month === b.key);
        const get = (cat: LedgerCategory) => int(rows.find((r) => r.category === cat)?.total);
        return {
          month: b.month,
          disbursed: get('LOAN_DISBURSEMENT'),
          collected: get('LOAN_REPAYMENT_PRINCIPAL') + get('SERVICE_CHARGE_INCOME'),
          savingsNet: get('SAVINGS_DEPOSIT') - get('SAVINGS_WITHDRAWAL'),
        };
      });

      const recent = await db
        .select()
        .from(ledgerEntries)
        .where(scopeWhere(user, ledgerEntries))
        .orderBy(desc(ledgerEntries.entryDate), desc(ledgerEntries.createdSeq))
        .limit(8);

      const summary: DashboardSummary = {
        kpis: {
          activeMembers: int(m.active),
          totalMembers: int(m.total),
          activeLoans: int(l.active),
          overdueLoans: int(l.overdue),
          totalDisbursed: int(l.disbursed),
          totalOutstanding: int(l.outstanding),
          overdueAmount: int(l.overdueAmount),
          totalSavings: int(m.savings),
          todayCollection: int(c.v),
          collectionRate: int(l.payable) > 0 ? Math.min(100, Number(((int(l.paid) / int(l.payable)) * 100).toFixed(1))) : 100,
        },
        samityBreakdown: samityRows.map((s) => ({
          samityId: s.id,
          samityName: s.name,
          samityNameBn: s.nameBn,
          meetingDay: s.meetingDay,
          memberCount: int(mb.get(s.id)?.n),
          outstanding: int(lb.get(s.id)?.outstanding),
          savings: int(mb.get(s.id)?.savings),
          overdueCount: int(lb.get(s.id)?.overdue),
        })),
        monthlySeries,
        recentLedger: recent.map(({ createdSeq: _s, recordedById: _r, ...e }) => ({ ...e, memberId: e.memberId ?? undefined, loanId: e.loanId ?? undefined })),
      };
      res.json(summary);
    }),
  );

  router.get(
    '/savings',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const transactions = await db
        .select()
        .from(savingsTransactions)
        .where(scopeWhere(user, savingsTransactions))
        .orderBy(desc(savingsTransactions.transactedAt), desc(savingsTransactions.createdSeq))
        .limit(listLimit(req.query.limit));
      const [tot] = await db
        .select({
          deposits: sql<number>`coalesce(sum(${savingsTransactions.amount}) filter (where ${savingsTransactions.type} = 'DEPOSIT'), 0)::int`,
          withdrawals: sql<number>`coalesce(sum(${savingsTransactions.amount}) filter (where ${savingsTransactions.type} = 'WITHDRAWAL'), 0)::int`,
        })
        .from(savingsTransactions)
        .where(scopeWhere(user, savingsTransactions));
      const [bal] = await db.select({ v: sql<number>`coalesce(sum(${members.savingsBalance}), 0)::int` }).from(members).where(scopeWhere(user, members));
      const links = await reversalLinks(db, user.orgId, transactions.map((t) => t.receiptNo), transactions.flatMap((t) => (t.reversalId ? [t.reversalId] : [])));
      res.json({
        transactions: transactions.map(({ createdSeq: _s, recordedById: _r, reversalId, ...t }) => ({
          ...t,
          note: t.note ?? undefined,
          reversedBy: links.reversedBy.get(t.receiptNo),
          reversalOf: reversalId ? links.reversalOf.get(reversalId) : undefined,
        })),
        summary: { totalBalance: int(bal.v), totalDeposits: int(tot.deposits), totalWithdrawals: int(tot.withdrawals) },
      });
    }),
  );

  router.post(
    '/savings/transaction',
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = savingsTxSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid savings transaction', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const transaction = await db.transaction((tx) => postSavings(tx, req, user, parsed.data.memberId, parsed.data.type, parsed.data.amount, parsed.data.note));
      const member = await findMember(db, parsed.data.memberId);
      res.status(201).json({ transaction, member: presentMember(member!, user) });
    }),
  );

  router.get(
    '/ledger',
    ah(async (req, res) => {
      const user = req.authUser!;
      const { direction, category, search } = req.query;
      const conds: (SQL | undefined)[] = [scopeWhere(user, ledgerEntries)];
      if (direction === 'INFLOW' || direction === 'OUTFLOW') conds.push(eq(ledgerEntries.direction, direction));
      if (typeof category === 'string' && LEDGER_CATEGORIES.includes(category as LedgerCategory)) {
        conds.push(eq(ledgerEntries.category, category as LedgerCategory));
      }
      if (typeof search === 'string' && search.trim()) {
        const q = likeTerm(search);
        conds.push(or(ilike(ledgerEntries.description, q), ilike(ledgerEntries.referenceNo, q), ilike(ledgerEntries.recordedBy, q)));
      }
      const where = and(...conds);
      const db = getDb();
      const entries = await db
        .select()
        .from(ledgerEntries)
        .where(where)
        .orderBy(desc(ledgerEntries.entryDate), desc(ledgerEntries.createdSeq))
        .limit(listLimit(req.query.limit));
      const [t] = await db
        .select({
          inflow: sql<number>`coalesce(sum(${ledgerEntries.amount}) filter (where ${ledgerEntries.direction} = 'INFLOW'), 0)::int`,
          outflow: sql<number>`coalesce(sum(${ledgerEntries.amount}) filter (where ${ledgerEntries.direction} = 'OUTFLOW'), 0)::int`,
        })
        .from(ledgerEntries)
        .where(where);
      const links = await reversalLinks(db, user.orgId, entries.map((e) => e.referenceNo), entries.flatMap((e) => (e.reversalId ? [e.reversalId] : [])));
      res.json({
        entries: entries.map(({ createdSeq: _s, recordedById: _r, reversalId, ...e }) => ({
          ...e,
          memberId: e.memberId ?? undefined,
          loanId: e.loanId ?? undefined,
          reversedBy: links.reversedBy.get(e.referenceNo),
          reversalOf: reversalId ? links.reversalOf.get(reversalId) : undefined,
        })),
        totals: { totalInflow: int(t.inflow), totalOutflow: int(t.outflow), netBalance: int(t.inflow) - int(t.outflow) },
      });
    }),
  );

  router.post(
    '/ledger/entry',
    requirePermission('ledger:entry'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = ledgerEntrySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid ledger entry', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const [branch] = await db.select().from(branches).where(eq(branches.id, parsed.data.branchId));
      if (!branch || branch.orgId !== user.orgId || (user.role !== 'ADMIN' && branch.id !== user.branchId)) {
        res.status(400).json({ error: 'Invalid branch for this organization' });
        return;
      }
      const direction = directionOf(parsed.data.category);
      if (parsed.data.direction && parsed.data.direction !== direction) {
        res.status(400).json({ error: `${parsed.data.category} must be recorded as ${direction}.` });
        return;
      }
      const today = todayIso();
      const entryDate = parsed.data.entryDate || today;
      const earliest = addDays(today, -config.ledgerBackdateDays);
      if (!isValidIsoDate(entryDate) || entryDate > today || entryDate < earliest) {
        res.status(400).json({ error: `Entry date must be a valid date within the last ${config.ledgerBackdateDays} days.` });
        return;
      }

      const entry = await db.transaction(async (tx) => {
        const referenceNo = await nextCode(tx, user.orgId, parsed.data.category === 'OPERATING_EXPENSE' ? 'EXP' : 'INC');
        const [row] = await recordCashMovements(
          tx,
          { orgId: user.orgId, branchId: branch.id, entryDate, referenceNo, user, sourceType: 'manual', journalDescription: parsed.data.description },
          [{ category: parsed.data.category, description: parsed.data.description, amount: parsed.data.amount }],
        );
        await audit(req, 'ledger.entry', 'ledger', row.id, { referenceNo, category: row.category, amount: row.amount, entryDate }, { ex: tx });
        const { createdSeq: _s, recordedById: _r, ...e } = row;
        return { ...e, memberId: e.memberId ?? undefined, loanId: e.loanId ?? undefined };
      });
      res.status(201).json({ entry });
    }),
  );

  return router;
}
