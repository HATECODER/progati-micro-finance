import express from 'express';
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import {
  branches, installmentCollections, loanInstallments, loans, members, organizations, reversals, samities, savingsTransactions, smsOutbox,
} from '../db/schema.ts';
import { ah, HttpError } from '../db/util.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { collectPayment, postSavings } from '../services/payments.ts';
import { audit } from '../audit.ts';
import { can, inScope, isValidIsoDate, requirePermission, todayIso } from '../security.ts';
import { openLoan } from '../db/repo.ts';

const submitSchema = z.object({
  samityId: z.string().min(1).max(64),
  entries: z
    .array(
      z.object({
        memberId: z.string().min(1).max(64),
        loanId: z.string().min(1).max(64).optional(),
        loanAmount: z.number().int().min(0).max(5000000).optional(),
        savingsAmount: z.number().int().min(0).max(1000000).optional(),
      }),
    )
    .min(1)
    .max(300),
});

export function createFieldRouter() {
  const router = express.Router();

  /** Meeting-day collection sheet for one samity: what each member owes as of the date. */
  router.get(
    '/collection-sheet',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const samityId = String(req.query.samityId || '');
      const date = typeof req.query.date === 'string' && req.query.date ? req.query.date : todayIso();
      if (!isValidIsoDate(date)) return void res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      const [samity] = await db.select().from(samities).where(eq(samities.id, samityId));
      if (!samity || !inScope(user, samity)) return void res.status(404).json({ error: 'Samity not found' });
      const [branch] = await db.select().from(branches).where(eq(branches.id, samity.branchId));

      const memberRows = await db
        .select({ id: members.id, memberCode: members.memberCode, fullName: members.fullName, fullNameBn: members.fullNameBn, savingsBalance: members.savingsBalance, phone: members.phone })
        .from(members)
        .where(and(eq(members.samityId, samity.id), eq(members.status, 'ACTIVE')))
        .orderBy(asc(members.memberCode));
      const memberIds = memberRows.map((m) => m.id);

      const loanRows = memberIds.length
        ? await db
            .select({
              id: loans.id, memberId: loans.memberId, loanCode: loans.loanCode, productName: loans.productName,
              installmentAmount: loans.installmentAmount, status: loans.status, nextDueDate: loans.nextDueDate,
              outstanding: sql<number>`(${loans.totalPayable} - ${loans.paidAmount})::int`,
            })
            .from(loans)
            .where(and(inArray(loans.memberId, memberIds), openLoan()))
        : [];
      const owedExpr = sql<number>`coalesce(sum(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid}), 0)::int`;
      const dueRows = loanRows.length
        ? await db
            .select({
              loanId: loanInstallments.loanId,
              dueNow: owedExpr,
              arrears: sql<number>`coalesce(sum(${loanInstallments.principalDue} + ${loanInstallments.serviceChargeDue} - ${loanInstallments.principalPaid} - ${loanInstallments.serviceChargePaid}) filter (where ${loanInstallments.dueDate} < ${date}), 0)::int`,
            })
            .from(loanInstallments)
            .where(and(inArray(loanInstallments.loanId, loanRows.map((l) => l.id)), lte(loanInstallments.dueDate, date)))
            .groupBy(loanInstallments.loanId)
        : [];
      const dueBy = new Map(dueRows.map((d) => [d.loanId, d]));

      const rows = memberRows.map(({ phone: _p, ...m }) => ({
        member: m,
        loans: loanRows
          .filter((l) => l.memberId === m.id)
          .map(({ memberId: _m, ...l }) => ({
            ...l,
            outstanding: Number(l.outstanding),
            dueNow: Number(dueBy.get(l.id)?.dueNow ?? 0),
            arrears: Number(dueBy.get(l.id)?.arrears ?? 0),
          })),
      }));
      res.json({
        samity,
        branch: branch ? { id: branch.id, name: branch.name, nameBn: branch.nameBn } : null,
        date,
        rows,
        totals: {
          members: rows.length,
          borrowers: rows.filter((r) => r.loans.length > 0).length,
          dueNow: rows.reduce((s, r) => s + r.loans.reduce((x, l) => x + l.dueNow, 0), 0),
          arrears: rows.reduce((s, r) => s + r.loans.reduce((x, l) => x + l.arrears, 0), 0),
          savings: rows.reduce((s, r) => s + r.member.savingsBalance, 0),
        },
      });
    }),
  );

  /**
   * Post a whole meeting's collections (loan installments + savings deposits) atomically.
   * Safe to retry with the same Idempotency-Key — the offline field app relies on this.
   */
  router.post(
    '/collection-sheet/submit',
    requirePermission('loan:collect'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = submitSchema.safeParse(req.body);
      if (!parsed.success) return void res.status(400).json({ error: 'Invalid collection sheet', details: parsed.error.flatten() });
      const user = req.authUser!;
      const db = getDb();
      const [samity] = await db.select().from(samities).where(eq(samities.id, parsed.data.samityId));
      if (!samity || !inScope(user, samity)) return void res.status(404).json({ error: 'Samity not found' });

      const result = await db.transaction(async (tx) => {
        const receipts: Array<{ memberId: string; kind: 'LOAN' | 'SAVINGS'; receiptNo: string; amount: number }> = [];
        for (const e of parsed.data.entries) {
          const [m] = await tx.select({ samityId: members.samityId, code: members.memberCode }).from(members).where(eq(members.id, e.memberId));
          if (!m || m.samityId !== samity.id) throw new HttpError(400, `Member ${e.memberId} is not in this samity.`);
          if (e.loanAmount && e.loanAmount > 0) {
            if (!e.loanId) throw new HttpError(400, `Loan is required for member ${m.code}.`);
            const [l] = await tx.select({ memberId: loans.memberId }).from(loans).where(eq(loans.id, e.loanId));
            if (!l || l.memberId !== e.memberId) throw new HttpError(400, `Loan does not belong to member ${m.code}.`);
            const r = await collectPayment(tx, req, user, e.loanId, e.loanAmount, 'Collection sheet');
            receipts.push({ memberId: e.memberId, kind: 'LOAN', receiptNo: r.collection.receiptNo, amount: e.loanAmount });
          }
          if (e.savingsAmount && e.savingsAmount > 0) {
            const t = await postSavings(tx, req, user, e.memberId, 'DEPOSIT', e.savingsAmount, 'Collection sheet');
            receipts.push({ memberId: e.memberId, kind: 'SAVINGS', receiptNo: t.receiptNo, amount: e.savingsAmount });
          }
        }
        if (receipts.length === 0) throw new HttpError(400, 'Nothing to post: all amounts are zero.');
        const total = receipts.reduce((s, r) => s + r.amount, 0);
        await audit(req, 'collection_sheet.submit', 'samity', samity.id, { entries: receipts.length, total }, { ex: tx });
        return { receipts, total };
      });
      res.status(201).json(result);
    }),
  );

  /** Data for a printable receipt (rendered and printed / saved as PDF by the browser). */
  router.get(
    '/receipts/:receiptNo',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const receiptNo = req.params.receiptNo.slice(0, 40);
      const [org] = await db.select().from(organizations).where(eq(organizations.id, user.orgId));
      const orgInfo = { name: org.name, nameBn: org.nameBn, address: org.address, phone: org.phone, registrationNo: org.registrationNo };
      // A reprinted receipt must say if it was cancelled.
      const [rev] = await db
        .select({ reversalNo: reversals.reversalReference, reason: reversals.reason, reversedAt: reversals.reversedAt })
        .from(reversals)
        .where(and(eq(reversals.orgId, user.orgId), eq(reversals.originalReference, receiptNo)));
      const reversal = rev ? { reversalNo: rev.reversalNo, reason: rev.reason, date: rev.reversedAt.toISOString().slice(0, 10) } : undefined;

      const [col] = await db
        .select({ c: installmentCollections, loan: loans })
        .from(installmentCollections)
        .innerJoin(loans, eq(installmentCollections.loanId, loans.id))
        .where(and(eq(installmentCollections.orgId, user.orgId), eq(installmentCollections.receiptNo, receiptNo), isNull(installmentCollections.reversalId)));
      if (col) {
        if (!inScope(user, col.c)) throw new HttpError(404, 'Receipt not found');
        const member = await memberInfo(col.c.memberId);
        return void res.json({
          kind: 'LOAN', receiptNo, date: col.c.collectedAt, amount: col.c.amount, collectedBy: col.c.collectedBy, org: orgInfo, member, reversal,
          loan: {
            loanCode: col.loan.loanCode, productName: col.loan.productName, installmentNo: col.c.installmentNo, principalPortion: col.c.principalPortion,
            serviceChargePortion: col.c.serviceChargePortion, outstandingAfter: col.c.outstandingAfter ?? col.loan.totalPayable - col.loan.paidAmount,
          },
        });
      }

      const [sav] = await db
        .select()
        .from(savingsTransactions)
        .where(and(eq(savingsTransactions.orgId, user.orgId), eq(savingsTransactions.receiptNo, receiptNo), isNull(savingsTransactions.reversalId)));
      if (sav && inScope(user, sav)) {
        const member = await memberInfo(sav.memberId);
        return void res.json({
          kind: 'SAVINGS', receiptNo, date: sav.transactedAt, amount: sav.amount, collectedBy: sav.recordedBy, org: orgInfo, member, reversal,
          savings: { type: sav.type, balanceAfter: sav.balanceAfter, note: sav.note },
        });
      }
      res.status(404).json({ error: 'Receipt not found' });
    }),
  );

  router.get(
    '/sms/outbox',
    requirePermission('audit:view'),
    ah(async (req, res) => {
      const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
      const user = req.authUser!;
      // Branch managers see only messages to members of their own branch.
      const rows = (
        await getDb()
          .select({ m: smsOutbox })
          .from(smsOutbox)
          .leftJoin(members, eq(smsOutbox.memberId, members.id))
          .where(user.role === 'ADMIN' ? eq(smsOutbox.orgId, user.orgId) : and(eq(smsOutbox.orgId, user.orgId), eq(members.branchId, user.branchId)))
          .orderBy(desc(smsOutbox.seq))
          .limit(limit)
      ).map((r) => r.m);
      const showFull = can(req.authUser!, 'member:viewPii');
      res.json({
        messages: rows.map(({ seq: _s, dedupeKey: _d, claimedAt: _c, ...m }) => ({
          ...m,
          phone: showFull ? m.phone : `${m.phone.slice(0, 5)}•••${m.phone.slice(-3)}`,
        })),
      });
    }),
  );

  return router;
}

async function memberInfo(memberId: string) {
  const [m] = await getDb()
    .select({ memberCode: members.memberCode, fullName: members.fullName, fullNameBn: members.fullNameBn, samityName: samities.name, samityNameBn: samities.nameBn })
    .from(members)
    .innerJoin(samities, eq(members.samityId, samities.id))
    .where(eq(members.id, memberId));
  return m;
}
