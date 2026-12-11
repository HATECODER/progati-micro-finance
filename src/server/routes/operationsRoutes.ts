import express from 'express';
import { and, asc, desc, eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import {
  branches, installmentCollections, loanInstallments, loanProducts, loans, members, organizations, reversals, samities, savingsTransactions,
} from '../db/schema.ts';
import { findMember, findMembers, toLoan } from '../db/repo.ts';
import { ah, HttpError, isUniqueViolation, makeId, nextCode, nextSeq, scopeWhere } from '../db/util.ts';
import { recordCashMovements } from '../accounting.ts';
import { audit } from '../audit.ts';
import { buildSchedule, deriveLoanState } from '../loans/schedule.ts';
import { loanTermsSchema, resolveTerms } from '../loans/terms.ts';
import { collectPayment } from '../services/payments.ts';
import { reversalLinks } from '../services/reversals.ts';
import { importExistingLoan, postOpeningSavings } from '../services/openingBalances.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { can, inScope, isValidIsoDate, maskTail, presentMember, requirePermission, todayIso } from '../security.ts';
import type { MemberPassbook, ScheduleInstallment } from '../../shared/types.ts';


const phone = z.string().trim().regex(/^[+0-9][0-9 -]{5,23}$/, 'Invalid phone number');

const createMemberSchema = z.object({
  samityId: z.string().min(1).max(64),
  fullName: z.string().trim().min(2).max(120),
  fullNameBn: z.string().trim().min(2).max(120),
  guardianName: z.string().trim().min(2).max(120),
  phone,
  nid: z.string().trim().regex(/^[0-9]{10,17}$/, 'NID must be 10–17 digits'),
  address: z.string().trim().min(2).max(200),
  occupation: z.string().trim().min(2).max(120),
  initialSavings: z.number().int().min(0).max(500000).optional(),
  /** The initial savings is a balance brought over from paper records, not cash received today. */
  savingsFromRecords: z.boolean().optional(),
  gender: z.enum(['F', 'M', 'O']).optional(),
  smsOptIn: z.boolean().optional(),
});

const updateMemberSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    fullNameBn: z.string().trim().min(2).max(120).optional(),
    phone: phone.optional(),
    address: z.string().trim().min(2).max(200).optional(),
    occupation: z.string().trim().min(2).max(120).optional(),
    status: z.enum(['ACTIVE', 'INACTIVE', 'SUSPENDED']).optional(),
    gender: z.enum(['F', 'M', 'O']).optional(),
    smsOptIn: z.boolean().optional(),
  })
  .strict();



const productSchema = z.object({
  name: z.string().trim().min(2).max(120),
  nameBn: z.string().trim().min(2).max(120),
  interestMethod: z.enum(['FLAT', 'DECLINING']),
  interestRate: z.number().min(0).max(60),
  frequency: z.enum(['WEEKLY', 'MONTHLY']),
  defaultInstallments: z.number().int().min(1).max(120),
  minAmount: z.number().int().min(1000),
  maxAmount: z.number().int().max(5000000),
  maxInstallments: z.number().int().min(1).max(120),
});


const existingLoanSchema = loanTermsSchema.extend({
  memberId: z.string().min(1).max(64),
  purpose: z.string().trim().min(2).max(200),
  disbursedAt: z.string().refine(isValidIsoDate, 'Use a date like 2026-03-15'),
  amountRepaid: z.number().int().min(0).max(5000000),
});

const collectInstallmentSchema = z.object({
  amount: z.number().int().positive().max(5000000),
  note: z.string().trim().max(200).optional(),
});

/** Schedule rows as shown to users, with each installment's status on the given business date. */
function presentInstallments(rows: Array<typeof loanInstallments.$inferSelect>, today: string): ScheduleInstallment[] {
  return rows.map(({ loanId: _l, ...r }) => {
    const totalDue = r.principalDue + r.serviceChargeDue;
    const totalPaid = r.principalPaid + r.serviceChargePaid;
    const status = totalPaid >= totalDue ? 'PAID' : r.dueDate < today ? 'OVERDUE' : totalPaid > 0 ? 'PARTIAL' : 'DUE';
    return { ...r, totalDue, totalPaid, status };
  });
}

/** Escape LIKE wildcards in user input. */
const likeTerm = (q: string) => `%${q.trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;

export function createOperationsRouter() {
  const router = express.Router();

  router.get(
    '/members',
    ah(async (req, res) => {
      const user = req.authUser!;
      const { samityId, status, search } = req.query;
      const conds: (SQL | undefined)[] = [scopeWhere(user, members)];
      if (typeof samityId === 'string' && samityId && samityId !== 'ALL') conds.push(eq(members.samityId, samityId));
      if (typeof status === 'string' && ['ACTIVE', 'INACTIVE', 'SUSPENDED'].includes(status)) {
        conds.push(eq(members.status, status as 'ACTIVE'));
      }
      if (typeof search === 'string' && search.trim()) {
        const q = likeTerm(search);
        conds.push(
          or(
            ilike(members.fullName, q),
            ilike(members.fullNameBn, q),
            ilike(members.memberCode, q),
            ilike(members.phone, q),
            can(user, 'member:viewPii') ? ilike(members.nid, q) : undefined,
          ),
        );
      }
      const rows = await findMembers(getDb(), and(...conds));
      res.json({ members: rows.map((m) => presentMember(m, user)) });
    }),
  );

  router.post(
    '/members',
    requirePermission('member:create'),
    ah(async (req, res) => {
      const parsed = createMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid member payload', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      if (parsed.data.savingsFromRecords && (parsed.data.initialSavings ?? 0) > 0 && !can(user, 'opening:enter')) {
        res.status(403).json({ error: 'Only a branch manager or admin can enter savings brought over from paper records.' });
        return;
      }
      const db = getDb();
      const [samity] = await db.select().from(samities).where(eq(samities.id, parsed.data.samityId));
      if (!samity || !inScope(user, samity)) {
        res.status(400).json({ error: 'Selected Samity not found in organization' });
        return;
      }

      try {
        const memberId = await db.transaction(async (tx) => {
          const [org] = await tx.select().from(organizations).where(eq(organizations.id, user.orgId));
          const prefix = org?.code.split('-')[0] || 'PRG';
          const today = todayIso();
          const { initialSavings = 0, savingsFromRecords = false, smsOptIn, ...fields } = parsed.data;
          const opening = savingsFromRecords && initialSavings > 0;
          const [m] = await tx
            .insert(members)
            .values({
              id: makeId('mem'),
              orgId: user.orgId,
              branchId: samity.branchId,
              memberCode: `${prefix}-${await nextSeq(tx, user.orgId, 'MEM')}`,
              joinedAt: today,
              status: 'ACTIVE',
              savingsBalance: opening ? 0 : initialSavings,
              smsOptIn: smsOptIn === false ? 0 : 1,
              ...fields,
            })
            .returning();

          if (opening) {
            await postOpeningSavings(tx, user, m, initialSavings);
          } else if (initialSavings > 0) {
            const receiptNo = await nextCode(tx, user.orgId, 'SAV');
            await tx.insert(savingsTransactions).values({
              id: makeId('sav'), orgId: user.orgId, branchId: m.branchId, memberId: m.id, type: 'DEPOSIT', amount: initialSavings,
              balanceAfter: initialSavings, transactedAt: today, recordedBy: user.nameBn, recordedById: user.id, receiptNo,
              note: 'ভর্তিকালীন প্রাথমিক সঞ্চয় জমা',
            });
            await recordCashMovements(
              tx,
              { orgId: user.orgId, branchId: m.branchId, entryDate: today, referenceNo: receiptNo, user, sourceType: 'savings', sourceId: m.id, journalDescription: `Initial savings ${m.memberCode}` },
              [{ category: 'SAVINGS_DEPOSIT', description: `প্রাথমিক সঞ্চয় জমা: ${m.fullNameBn} (${m.memberCode})`, amount: initialSavings, memberId: m.id }],
            );
          }
          await audit(req, 'member.create', 'member', m.id, { memberCode: m.memberCode, initialSavings, savingsFromRecords: opening }, { ex: tx });
          return m.id;
        });
        res.status(201).json({ member: presentMember((await findMember(db, memberId))!, user) });
      } catch (err) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: 'A member with this NID is already registered.' });
          return;
        }
        throw err;
      }
    }),
  );

  router.patch(
    '/members/:id',
    requirePermission('member:update'),
    ah(async (req, res) => {
      const parsed = updateMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update payload', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const updated = await db.transaction(async (tx) => {
        const [m] = await tx.select().from(members).where(and(eq(members.id, req.params.id), scopeWhere(user, members))).for('update');
        if (!m) return null;
        const before = Object.fromEntries(Object.keys(parsed.data).map((k) => [k, m[k as keyof typeof m]]));
        const { smsOptIn, ...rest } = parsed.data;
        const patch = { ...rest, ...(smsOptIn === undefined ? {} : { smsOptIn: smsOptIn ? 1 : 0 }) };
        if (Object.keys(patch).length > 0) await tx.update(members).set(patch).where(eq(members.id, m.id));
        await audit(req, 'member.update', 'member', m.id, { before, after: parsed.data }, { ex: tx });
        return m.id;
      });
      if (!updated) {
        res.status(404).json({ error: 'Member not found' });
        return;
      }
      res.json({ member: presentMember((await findMember(db, updated))!, user) });
    }),
  );

  router.get(
    '/loans',
    ah(async (req, res) => {
      const user = req.authUser!;
      const { status, samityId, memberId, search } = req.query;
      const conds: (SQL | undefined)[] = [scopeWhere(user, loans)];
      if (typeof status === 'string' && ['ACTIVE', 'OVERDUE', 'COMPLETED', 'CANCELLED'].includes(status)) conds.push(eq(loans.status, status as 'ACTIVE'));
      if (typeof samityId === 'string' && samityId && samityId !== 'ALL') conds.push(eq(loans.samityId, samityId));
      if (typeof memberId === 'string' && memberId) conds.push(eq(loans.memberId, memberId));
      if (typeof search === 'string' && search.trim()) {
        const q = likeTerm(search);
        conds.push(
          or(ilike(loans.loanCode, q), ilike(loans.productName, q), ilike(members.fullName, q), ilike(members.fullNameBn, q), ilike(members.memberCode, q)),
        );
      }
      const rows = await getDb()
        .select({ loan: loans })
        .from(loans)
        .innerJoin(members, eq(loans.memberId, members.id))
        .where(and(...conds))
        .orderBy(desc(loans.createdSeq));
      res.json({ loans: rows.map((r) => toLoan(r.loan)) });
    }),
  );

  /** A loan disbursed on paper and still being repaid: brought over when the branch starts using Progoti. */
  router.post(
    '/loans/existing',
    requirePermission('opening:enter'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = existingLoanSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid loan details', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const result = await getDb().transaction((tx) => importExistingLoan(tx, req, user, parsed.data));
      res.status(201).json(result);
    }),
  );

  router.get(
    '/loans/:id/schedule',
    ah(async (req, res) => {
      const db = getDb();
      const [loan] = await db.select().from(loans).where(and(eq(loans.id, req.params.id), scopeWhere(req.authUser!, loans)));
      if (!loan) {
        res.status(404).json({ error: 'Loan not found' });
        return;
      }
      const rows = await db.select().from(loanInstallments).where(eq(loanInstallments.loanId, loan.id)).orderBy(asc(loanInstallments.installmentNo));
      const today = todayIso();
      res.json({ loan: toLoan(loan), installments: presentInstallments(rows, today), summary: deriveLoanState(rows, today) });
    }),
  );

  /** Everything for one member's printable passbook: savings history, each loan's schedule and payments. */
  router.get(
    '/members/:id/passbook',
    ah(async (req, res) => {
      const user = req.authUser!;
      const db = getDb();
      const [row] = await db
        .select({ m: members, samity: samities, branch: branches })
        .from(members)
        .innerJoin(samities, eq(members.samityId, samities.id))
        .innerJoin(branches, eq(members.branchId, branches.id))
        .where(and(eq(members.id, req.params.id), scopeWhere(user, members)));
      if (!row) throw new HttpError(404, 'Member not found');
      const { m } = row;
      const [org] = await db.select().from(organizations).where(eq(organizations.id, user.orgId));
      const today = todayIso();

      const savingsRows = await db
        .select()
        .from(savingsTransactions)
        .where(eq(savingsTransactions.memberId, m.id))
        .orderBy(asc(savingsTransactions.createdSeq));
      const loanRows = await db.select().from(loans).where(eq(loans.memberId, m.id)).orderBy(asc(loans.createdSeq));
      const loanIds = loanRows.map((l) => l.id);
      const scheduleRows = loanIds.length
        ? await db.select().from(loanInstallments).where(inArray(loanInstallments.loanId, loanIds)).orderBy(asc(loanInstallments.installmentNo))
        : [];
      const paymentRows = loanIds.length
        ? await db.select().from(installmentCollections).where(inArray(installmentCollections.loanId, loanIds)).orderBy(asc(installmentCollections.createdSeq))
        : [];
      const cancellations = loanIds.length
        ? await db
            .select()
            .from(reversals)
            .where(and(eq(reversals.orgId, user.orgId), eq(reversals.kind, 'LOAN_DISBURSEMENT'), inArray(reversals.loanId, loanIds)))
        : [];
      const links = await reversalLinks(
        db,
        user.orgId,
        [...savingsRows, ...paymentRows].map((r) => r.receiptNo),
        [...savingsRows, ...paymentRows].flatMap((r) => (r.reversalId ? [r.reversalId] : [])),
      );
      const linkFields = (r: { receiptNo: string; reversalId: string | null }) => ({
        reversedBy: links.reversedBy.get(r.receiptNo),
        reversalOf: r.reversalId ? links.reversalOf.get(r.reversalId) : undefined,
      });

      const passbook: MemberPassbook = {
        asOf: today,
        org: { name: org.name, nameBn: org.nameBn, address: org.address, phone: org.phone, registrationNo: org.registrationNo },
        member: {
          memberCode: m.memberCode, fullName: m.fullName, fullNameBn: m.fullNameBn, guardianName: m.guardianName, phone: m.phone,
          nid: can(user, 'member:viewPii') ? m.nid : maskTail(m.nid), address: m.address, joinedAt: m.joinedAt, status: m.status,
          samityName: row.samity.name, samityNameBn: row.samity.nameBn, branchName: row.branch.name, branchNameBn: row.branch.nameBn,
        },
        savings: {
          balance: m.savingsBalance,
          openingBalance: m.savingsBalance - savingsRows.reduce((a, s) => a + (s.type === 'DEPOSIT' ? s.amount : -s.amount), 0),
          totalDeposits: savingsRows.filter((s) => s.type === 'DEPOSIT').reduce((a, s) => a + s.amount, 0),
          totalWithdrawals: savingsRows.filter((s) => s.type === 'WITHDRAWAL').reduce((a, s) => a + s.amount, 0),
          transactions: savingsRows.map((s) => ({
            date: s.transactedAt, receiptNo: s.receiptNo, type: s.type, amount: s.amount, balanceAfter: s.balanceAfter,
            recordedBy: s.recordedBy, note: s.note ?? undefined, ...linkFields(s),
          })),
        },
        loans: loanRows.map((l) => {
          const schedule = scheduleRows.filter((r) => r.loanId === l.id);
          const cancel = cancellations.find((c) => c.loanId === l.id);
          const payments = paymentRows.filter((p) => p.loanId === l.id);
          return {
            loan: toLoan(l),
            installments: presentInstallments(schedule, today),
            payments: payments.map((p) => ({
              date: p.collectedAt, receiptNo: p.receiptNo, installmentNo: p.installmentNo, amount: p.amount, principalPortion: p.principalPortion,
              serviceChargePortion: p.serviceChargePortion, outstandingAfter: p.outstandingAfter, collectedBy: p.collectedBy, ...linkFields(p),
            })),
            paidBeforeRecords: l.paidAmount - payments.reduce((a, p) => a + p.amount, 0),
            arrears: l.status === 'CANCELLED' ? 0 : deriveLoanState(schedule, today).arrears,
            cancelled: cancel ? { reversalNo: cancel.reversalReference, reason: cancel.reason, date: cancel.reversedAt.toISOString().slice(0, 10) } : undefined,
          };
        }),
      };
      res.json(passbook);
    }),
  );

  router.get(
    '/loan-products',
    ah(async (req, res) => {
      const rows = await getDb().select().from(loanProducts).where(eq(loanProducts.orgId, req.authUser!.orgId)).orderBy(asc(loanProducts.name));
      res.json({
        products: rows.map((p) => {
          // Disclose the effective rate of a typical loan under each product.
          const sample = buildSchedule({ method: p.interestMethod, principal: Math.max(p.minAmount, 10000), rate: p.interestRate, count: p.defaultInstallments, frequency: p.frequency, firstDueDate: todayIso() });
          return { ...p, active: p.active === 1, typicalEffectiveRate: sample.effectiveRate };
        }),
      });
    }),
  );

  router.post(
    '/loan-products',
    requirePermission('product:manage'),
    ah(async (req, res) => {
      const parsed = productSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid product', details: parsed.error.flatten() });
        return;
      }
      const p = parsed.data;
      if (p.minAmount > p.maxAmount || p.defaultInstallments > p.maxInstallments) {
        res.status(400).json({ error: 'minAmount must be ≤ maxAmount and defaultInstallments ≤ maxInstallments.' });
        return;
      }
      try {
        const [row] = await getDb().insert(loanProducts).values({ id: makeId('prd'), orgId: req.authUser!.orgId, ...p }).returning();
        await audit(req, 'product.create', 'loan_product', row.id, { name: row.name, method: row.interestMethod, rate: row.interestRate });
        res.status(201).json({ product: { ...row, active: row.active === 1 } });
      } catch (err) {
        if (isUniqueViolation(err)) return void res.status(409).json({ error: 'A product with this name already exists.' });
        throw err;
      }
    }),
  );

  /**
   * Edit a product or switch it off/on. Applications already made under it are re-checked at approval and
   * disbursement: if the terms changed they are refused and must be made again, so nobody gets terms they
   * were not approved for.
   */
  router.patch(
    '/loan-products/:id',
    requirePermission('product:manage'),
    ah(async (req, res) => {
      const parsed = productSchema.partial().extend({ active: z.boolean().optional() }).strict().safeParse(req.body);
      if (!parsed.success || Object.keys(parsed.data).length === 0) {
        res.status(400).json({ error: 'Invalid product changes', details: parsed.success ? undefined : parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const { active, ...fields } = parsed.data;
      try {
        const row = await getDb().transaction(async (tx) => {
          const [before] = await tx.select().from(loanProducts).where(and(eq(loanProducts.id, req.params.id), eq(loanProducts.orgId, user.orgId))).for('update');
          if (!before) throw new HttpError(404, 'Loan product not found');
          const next = { ...before, ...fields };
          if (next.minAmount > next.maxAmount || next.defaultInstallments > next.maxInstallments) {
            throw new HttpError(400, 'minAmount must be ≤ maxAmount and defaultInstallments ≤ maxInstallments.');
          }
          const [updated] = await tx
            .update(loanProducts)
            .set({ ...fields, ...(active === undefined ? {} : { active: active ? 1 : 0 }) })
            .where(eq(loanProducts.id, before.id))
            .returning();
          const changes: Record<string, { from: unknown; to: unknown }> = {};
          for (const k of Object.keys(parsed.data) as Array<keyof typeof before>) {
            if (before[k] !== updated[k]) changes[k] = { from: before[k], to: updated[k] };
          }
          await audit(req, 'product.update', 'loan_product', before.id, { name: updated.name, changes }, { ex: tx });
          return updated;
        });
        res.json({ product: { ...row, active: row.active === 1 } });
      } catch (err) {
        if (isUniqueViolation(err)) return void res.status(409).json({ error: 'A product with this name already exists.' });
        throw err;
      }
    }),
  );

  router.post(
    '/loans/preview',
    requirePermission('loan:apply'),
    ah(async (req, res) => {
      const parsed = loanTermsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid loan terms', details: parsed.error.flatten() });
        return;
      }
      const t = await resolveTerms(getDb(), req.authUser!, parsed.data);
      res.json({
        method: t.method, rate: t.rate, frequency: t.frequency, productName: t.productName,
        serviceCharge: t.serviceCharge, totalPayable: t.totalPayable, installmentAmount: t.installmentAmount,
        effectiveRate: t.effectiveRate, warnings: t.warnings,
        installments: t.rows.map((r) => ({ installmentNo: r.installmentNo, dueDate: r.dueDate, principalDue: r.principalDue, serviceChargeDue: r.serviceChargeDue })),
      });
    }),
  );

  // Loans are no longer disbursed in one step: see /loan-applications (apply → approve → disburse).
  router.post('/loans', (_req, res) => {
    res.status(410).json({
      error: 'Direct disbursement has been removed. Create a loan application; once a different approver approves it, disburse it.',
      code: 'USE_LOAN_APPLICATIONS',
    });
  });

  router.post(
    '/loans/:id/collect',
    requirePermission('loan:collect'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = collectInstallmentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid collection amount', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const db = getDb();
      const result = await db.transaction((tx) => collectPayment(tx, req, user, req.params.id, parsed.data.amount, parsed.data.note));
      const member = await findMember(db, result.loan.memberId);
      res.status(201).json({ loan: toLoan(result.loan), collection: result.collection, member: member && presentMember(member, user) });
    }),
  );

  return router;
}
