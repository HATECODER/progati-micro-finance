import express from 'express';
import { and, between, eq, gt, inArray, lt, lte, ne, sql } from 'drizzle-orm';
import { getDb } from '../db/client.ts';
import { branches, installmentCollections, loanInstallments, loans, members, savingsTransactions } from '../db/schema.ts';
import { ah, scopeWhere } from '../db/util.ts';
import { balanceSheet, incomeStatement, trialBalance } from '../accounting.ts';
import { addDays, daysBetween, PAR_BUCKETS, parBucketFor } from '../finance.ts';
import { requirePermission, isValidIsoDate, todayIso } from '../security.ts';
import { notCancelled, openLoan } from '../db/repo.ts';

function dateParam(v: unknown, fallback: string): string | null {
  if (v === undefined || v === '') return fallback;
  return typeof v === 'string' && isValidIsoDate(v) ? v : null;
}

export function createReportsRouter() {
  const router = express.Router();

  /** Portfolio at risk: ageing of outstanding principal by days past due, with provisioning. */
  router.get(
    '/reports/par',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const today = todayIso();
      const open = await db
        .select({
          id: loans.id,
          loanCode: loans.loanCode,
          memberCode: members.memberCode,
          memberName: members.fullName,
          memberNameBn: members.fullNameBn,
          samityId: loans.samityId,
          principalOutstanding: sql<number>`(${loans.principalAmount} - ${loans.principalPaid})::int`,
          totalOutstanding: sql<number>`(${loans.totalPayable} - ${loans.paidAmount})::int`,
          nextDueDate: loans.nextDueDate,
        })
        .from(loans)
        .innerJoin(members, eq(loans.memberId, members.id))
        .where(and(scopeWhere(user, loans), openLoan(), gt(sql`${loans.totalPayable} - ${loans.paidAmount}`, 0)));

      const arrearsRows = open.length
        ? await db
            .select({
              loanId: loanInstallments.loanId,
              arrears: sql<number>`sum(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid})::int`,
            })
            .from(loanInstallments)
            .where(and(inArray(loanInstallments.loanId, open.map((l) => l.id)), lt(loanInstallments.dueDate, today)))
            .groupBy(loanInstallments.loanId)
        : [];
      const arrearsBy = new Map(arrearsRows.map((r) => [r.loanId, Number(r.arrears)]));

      const loansOut = open.map((l) => {
        const dpd = l.nextDueDate < today ? daysBetween(l.nextDueDate, today) : 0;
        const bucket = parBucketFor(dpd);
        return { ...l, principalOutstanding: Number(l.principalOutstanding), totalOutstanding: Number(l.totalOutstanding), daysPastDue: dpd, arrears: arrearsBy.get(l.id) ?? 0, bucket: bucket.key };
      });

      const totalPrincipal = loansOut.reduce((s, l) => s + l.principalOutstanding, 0);
      const buckets = PAR_BUCKETS.map((b) => {
        const inB = loansOut.filter((l) => l.bucket === b.key);
        const principal = inB.reduce((s, l) => s + l.principalOutstanding, 0);
        return {
          key: b.key, label: b.label, labelBn: b.labelBn, classification: b.classification, provisionRate: b.provisionRate,
          loanCount: inB.length, principalOutstanding: principal, arrears: inB.reduce((s, l) => s + l.arrears, 0),
          provisionRequired: Math.round(principal * b.provisionRate),
          share: totalPrincipal > 0 ? Number(((principal / totalPrincipal) * 100).toFixed(2)) : 0,
        };
      });
      const parAbove = (days: number) => {
        const p = loansOut.filter((l) => l.daysPastDue > days).reduce((s, l) => s + l.principalOutstanding, 0);
        return totalPrincipal > 0 ? Number(((p / totalPrincipal) * 100).toFixed(2)) : 0;
      };

      res.json({
        asOf: today,
        totalPrincipalOutstanding: totalPrincipal,
        par1: parAbove(0),
        par30: parAbove(30),
        par90: parAbove(90),
        totalProvisionRequired: buckets.reduce((s, b) => s + b.provisionRequired, 0),
        buckets,
        loans: loansOut.filter((l) => l.daysPastDue > 0).sort((a, b) => b.daysPastDue - a.daysPastDue),
        note: 'Provisioning rates are defaults modelled on the MRA classification; confirm against the current MRA circular.',
      });
    }),
  );

  router.get(
    '/reports/trial-balance',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const asOf = dateParam(req.query.asOf, todayIso());
      if (!asOf) return void res.status(400).json({ error: 'asOf must be YYYY-MM-DD' });
      res.json(await trialBalance(getDb(), req.authUser!, asOf));
    }),
  );

  router.get(
    '/reports/income-statement',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const today = todayIso();
      const to = dateParam(req.query.to, today);
      const from = dateParam(req.query.from, `${today.slice(0, 7)}-01`);
      if (!to || !from || from > to) return void res.status(400).json({ error: 'from/to must be YYYY-MM-DD with from <= to' });
      res.json(await incomeStatement(getDb(), req.authUser!, from, to));
    }),
  );

  router.get(
    '/reports/balance-sheet',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const asOf = dateParam(req.query.asOf, todayIso());
      if (!asOf) return void res.status(400).json({ error: 'asOf must be YYYY-MM-DD' });
      res.json(await balanceSheet(getDb(), req.authUser!, asOf));
    }),
  );

  /**
   * Branch-wise MIS summary in the shape regulators and funders usually ask for (outreach,
   * disbursement, OTR / cumulative recovery, PAR, savings). Align columns with the official
   * MRA return template before filing; this is the data, not the official form.
   */
  router.get(
    '/reports/mis',
    requirePermission('reports:accounts'),
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const today = todayIso();
      const to = dateParam(req.query.to, today);
      const from = dateParam(req.query.from, `${today.slice(0, 7)}-01`);
      if (!to || !from || from > to) return void res.status(400).json({ error: 'from/to must be YYYY-MM-DD with from <= to' });

      const branchRows = await db
        .select()
        .from(branches)
        .where(user.role === 'ADMIN' ? eq(branches.orgId, user.orgId) : and(eq(branches.orgId, user.orgId), eq(branches.id, user.branchId)))
        .orderBy(branches.code);
      const ids = branchRows.map((b) => b.id);
      if (ids.length === 0) return void res.json({ from, to, rows: [] });
      const n = (v: unknown) => Number(v ?? 0);
      const owed = sql`(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid})`;
      const dueAmt = sql`(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue})`;

      const [mem, borrowers, disb, inst, cum, port, par30, sav, savFlow, coll] = await Promise.all([
        db.select({
          b: members.branchId, total: sql<number>`count(*)::int`,
          active: sql<number>`count(*) filter (where ${members.status} = 'ACTIVE')::int`,
          female: sql<number>`count(*) filter (where ${members.gender} = 'F')::int`,
          // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format -- SQL comparison in a parameterised Drizzle sql template, not HTML
          newMembers: sql<number>`count(*) filter (where ${members.joinedAt} between ${from} and ${to})::int`,
        }).from(members).where(inArray(members.branchId, ids)).groupBy(members.branchId),
        db.select({ b: loans.branchId, v: sql<number>`count(distinct ${loans.memberId})::int` })
          .from(loans).where(and(inArray(loans.branchId, ids), openLoan())).groupBy(loans.branchId),
        db.select({ b: loans.branchId, count: sql<number>`count(*)::int`, amount: sql<number>`coalesce(sum(${loans.principalAmount}),0)::int` })
          .from(loans).where(and(inArray(loans.branchId, ids), notCancelled(), between(loans.disbursedAt, from, to))).groupBy(loans.branchId),
        db.select({
          b: loans.branchId, due: sql<number>`coalesce(sum(${dueAmt}),0)::int`,
          onTime: sql<number>`coalesce(sum(${dueAmt}) filter (where ${loanInstallments.paidAt} is not null and ${loanInstallments.paidAt} <= ${loanInstallments.dueDate}),0)::int`,
        }).from(loanInstallments).innerJoin(loans, eq(loanInstallments.loanId, loans.id))
          .where(and(inArray(loans.branchId, ids), notCancelled(), between(loanInstallments.dueDate, from, to))).groupBy(loans.branchId),
        db.select({
          b: loans.branchId, due: sql<number>`coalesce(sum(${dueAmt}),0)::int`,
          paid: sql<number>`coalesce(sum(${loanInstallments.principalPaid} + ${loanInstallments.serviceChargePaid}),0)::int`,
          // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format -- SQL comparison in a parameterised Drizzle sql template, not HTML
          arrears: sql<number>`coalesce(sum(${owed}) filter (where ${loanInstallments.dueDate} < ${to}),0)::int`,
        }).from(loanInstallments).innerJoin(loans, eq(loanInstallments.loanId, loans.id))
          .where(and(inArray(loans.branchId, ids), notCancelled(), lte(loanInstallments.dueDate, to))).groupBy(loans.branchId),
        db.select({ b: loans.branchId, principal: sql<number>`coalesce(sum(${loans.principalAmount} - ${loans.principalPaid}),0)::int` })
          .from(loans).where(and(inArray(loans.branchId, ids), openLoan())).groupBy(loans.branchId),
        db.select({ b: loans.branchId, principal: sql<number>`coalesce(sum(${loans.principalAmount} - ${loans.principalPaid}),0)::int` })
          .from(loans).where(and(inArray(loans.branchId, ids), openLoan(), lt(loans.nextDueDate, addDays(to, -30)))).groupBy(loans.branchId),
        db.select({ b: members.branchId, v: sql<number>`coalesce(sum(${members.savingsBalance}),0)::int` })
          .from(members).where(inArray(members.branchId, ids)).groupBy(members.branchId),
        db.select({
          b: savingsTransactions.branchId,
          dep: sql<number>`coalesce(sum(${savingsTransactions.amount}) filter (where ${savingsTransactions.type} = 'DEPOSIT'),0)::int`,
          wd: sql<number>`coalesce(sum(${savingsTransactions.amount}) filter (where ${savingsTransactions.type} = 'WITHDRAWAL'),0)::int`,
        }).from(savingsTransactions)
          // Opening balances brought over from paper are not deposits made in the period.
          .where(and(inArray(savingsTransactions.branchId, ids), between(savingsTransactions.transactedAt, from, to), eq(savingsTransactions.opening, 0)))
          .groupBy(savingsTransactions.branchId),
        db.select({ b: installmentCollections.branchId, v: sql<number>`coalesce(sum(${installmentCollections.amount}),0)::int` })
          .from(installmentCollections).where(and(inArray(installmentCollections.branchId, ids), between(installmentCollections.collectedAt, from, to))).groupBy(installmentCollections.branchId),
      ]);
      const by = <T extends { b: string }>(rows: T[]) => new Map(rows.map((r) => [r.b, r]));
      const M = by(mem), B = by(borrowers), D = by(disb), I = by(inst), C = by(cum), P = by(port), P30 = by(par30), S = by(sav), SF = by(savFlow), CO = by(coll);
      const pct = (a: number, b: number) => (b > 0 ? Number(((a / b) * 100).toFixed(2)) : null);

      const build = (label: string, labelBn: string, get: <T>(m: Map<string, T>) => T[]) => {
        const sum = <T extends Record<string, unknown>>(m: Map<string, T>, k: keyof T) => get(m).reduce((s, r) => s + n(r?.[k]), 0);
        const outstanding = sum(P, 'principal');
        const dueInPeriod = sum(I, 'due');
        const cumDue = sum(C, 'due');
        return {
          branch: label, branchBn: labelBn,
          members: sum(M, 'total'), activeMembers: sum(M, 'active'), femaleMembers: sum(M, 'female'), newMembers: sum(M, 'newMembers'),
          borrowers: sum(B, 'v'),
          loansDisbursed: sum(D, 'count'), amountDisbursed: sum(D, 'amount'),
          collectedInPeriod: sum(CO, 'v'),
          dueInPeriod, paidOnTime: sum(I, 'onTime'), otrPercent: pct(sum(I, 'onTime'), dueInPeriod),
          cumulativeRecoveryPercent: pct(sum(C, 'paid'), cumDue),
          principalOutstanding: outstanding, arrears: sum(C, 'arrears'),
          par30Percent: pct(sum(P30, 'principal'), outstanding) ?? 0,
          savingsBalance: sum(S, 'v'), savingsDeposits: sum(SF, 'dep'), savingsWithdrawals: sum(SF, 'wd'),
        };
      };
      const rows = branchRows.map((b) => build(`${b.code} ${b.name}`, b.nameBn, (m) => [m.get(b.id)].filter(Boolean) as never[]));
      const total = build('Total', 'মোট', (m) => ids.map((id) => m.get(id)).filter(Boolean) as never[]);
      res.json({
        from, to, rows, total,
        notes: [
          'OTR = installment amount due in the period that was fully paid on or before its due date ÷ amount due in the period.',
          'Cumulative recovery = amount paid against installments due up to the end date ÷ amount due.',
          'Align with the official MRA return template before filing.',
        ],
      });
    }),
  );

  return router;
}
