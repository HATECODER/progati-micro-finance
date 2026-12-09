import express from 'express';
import { and, asc, desc, eq, ilike, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../db/client.ts';
import { loanInstallments, loanProducts, loans, members, organizations, samities, savingsTransactions } from '../db/schema.ts';
import { findMember, findMembers, toLoan } from '../db/repo.ts';
import { ah, HttpError, isUniqueViolation, makeId, nextCode, nextSeq, scopeWhere } from '../db/util.ts';
import { recordCashMovements } from '../accounting.ts';
import { audit } from '../audit.ts';
import { addIntervals } from '../finance.ts';
import { buildSchedule, deriveLoanState } from '../loans/schedule.ts';
import { collectPayment } from '../services/payments.ts';
import type { Tx } from '../db/client.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { can, inScope, presentMember, requirePermission, todayIso } from '../security.ts';
import type { AuthUser } from '../../shared/types.ts';

/** Commonly cited MRA ceiling on the effective (declining-balance) annual rate. Verify against the current circular. */
export const EFFECTIVE_RATE_WARNING = 24;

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

const loanTermsSchema = z.object({
  /** Use a configured product, or give the terms explicitly. */
  productId: z.string().min(1).max(64).optional(),
  productName: z.string().trim().min(2).max(120).optional(),
  interestMethod: z.enum(['FLAT', 'DECLINING']).optional(),
  interestRate: z.number().min(0).max(60).optional(),
  frequency: z.enum(['WEEKLY', 'MONTHLY']).optional(),
  principalAmount: z.number().int().min(1000).max(5000000),
  installmentCount: z.number().int().min(1).max(120),
});

const createLoanSchema = loanTermsSchema.extend({
  memberId: z.string().min(1).max(64),
  purpose: z.string().trim().min(2).max(200),
});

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

type LoanTermsInput = z.infer<typeof loanTermsSchema>;

/** Resolve product or explicit terms into a concrete schedule (throws HttpError on invalid terms). */
async function resolveTerms(ex: Tx | ReturnType<typeof getDb>, user: AuthUser, t: LoanTermsInput) {
  let method: 'FLAT' | 'DECLINING';
  let rate: number;
  let frequency: 'WEEKLY' | 'MONTHLY';
  let productName: string;
  let productId: string | undefined;
  if (t.productId) {
    const [p] = await ex.select().from(loanProducts).where(and(eq(loanProducts.id, t.productId), eq(loanProducts.orgId, user.orgId), eq(loanProducts.active, 1)));
    if (!p) throw new HttpError(400, 'Loan product not found');
    if (t.principalAmount < p.minAmount || t.principalAmount > p.maxAmount) {
      throw new HttpError(400, `Amount must be between ${p.minAmount} and ${p.maxAmount} for ${p.name}.`);
    }
    if (t.installmentCount > p.maxInstallments) throw new HttpError(400, `${p.name} allows at most ${p.maxInstallments} installments.`);
    ({ interestMethod: method, interestRate: rate, frequency } = p);
    productName = p.nameBn;
    productId = p.id;
  } else {
    if (t.interestRate === undefined || !t.frequency || !t.productName) {
      throw new HttpError(400, 'Choose a loan product, or give productName, interestRate and frequency.');
    }
    method = t.interestMethod ?? 'FLAT';
    rate = t.interestRate;
    frequency = t.frequency;
    productName = t.productName;
  }
  const today = todayIso();
  const built = buildSchedule({ method, principal: t.principalAmount, rate, count: t.installmentCount, frequency, firstDueDate: addIntervals(today, frequency) });
  const warnings: string[] = [];
  if (built.effectiveRate > EFFECTIVE_RATE_WARNING) {
    warnings.push(`Effective annual rate ${built.effectiveRate}% is above ${EFFECTIVE_RATE_WARNING}% (the commonly cited MRA ceiling on a declining-balance basis — verify).`);
  }
  return { method, rate, frequency, productName, productId, ...built, warnings };
}

const collectInstallmentSchema = z.object({
  amount: z.number().int().positive().max(5000000),
  note: z.string().trim().max(200).optional(),
});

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
          const { initialSavings = 0, smsOptIn, ...fields } = parsed.data;
          const [m] = await tx
            .insert(members)
            .values({
              id: makeId('mem'),
              orgId: user.orgId,
              branchId: samity.branchId,
              memberCode: `${prefix}-${await nextSeq(tx, user.orgId, 'MEM')}`,
              joinedAt: today,
              status: 'ACTIVE',
              savingsBalance: initialSavings,
              smsOptIn: smsOptIn === false ? 0 : 1,
              ...fields,
            })
            .returning();

          if (initialSavings > 0) {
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
          await audit(req, 'member.create', 'member', m.id, { memberCode: m.memberCode, initialSavings }, { ex: tx });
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
      if (typeof status === 'string' && ['ACTIVE', 'OVERDUE', 'COMPLETED'].includes(status)) conds.push(eq(loans.status, status as 'ACTIVE'));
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
      res.json({
        loan: toLoan(loan),
        installments: rows.map(({ loanId: _l, ...r }) => ({
          ...r,
          totalDue: r.principalDue + r.serviceChargeDue,
          totalPaid: r.principalPaid + r.serviceChargePaid,
          status: r.principalPaid + r.serviceChargePaid >= r.principalDue + r.serviceChargeDue ? 'PAID' : r.dueDate < today ? 'OVERDUE' : r.principalPaid + r.serviceChargePaid > 0 ? 'PARTIAL' : 'DUE',
        })),
        summary: deriveLoanState(rows, today),
      });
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
        res.status(201).json({ product: row });
      } catch (err) {
        if (isUniqueViolation(err)) return void res.status(409).json({ error: 'A product with this name already exists.' });
        throw err;
      }
    }),
  );

  router.post(
    '/loans/preview',
    requirePermission('loan:disburse'),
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

  router.post(
    '/loans',
    requirePermission('loan:disburse'),
    requireIdempotency,
    ah(async (req, res) => {
      const parsed = createLoanSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid loan disbursement data', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const result = await getDb().transaction(async (tx) => {
        const [member] = await tx.select().from(members).where(and(eq(members.id, parsed.data.memberId), scopeWhere(user, members))).for('update');
        if (!member) throw new HttpError(404, 'Member not found');
        if (member.status !== 'ACTIVE') throw new HttpError(400, 'Loans can only be disbursed to ACTIVE members.');

        const t = await resolveTerms(tx, user, parsed.data);
        const principal = parsed.data.principalAmount;
        const today = todayIso();
        const loanCode = `LN-${new Date().getFullYear()}-${String(await nextSeq(tx, user.orgId, 'LN')).padStart(4, '0')}`;
        const state = deriveLoanState(t.rows, today);

        const [row] = await tx
          .insert(loans)
          .values({
            id: makeId('loan'), orgId: user.orgId, branchId: member.branchId, samityId: member.samityId, memberId: member.id, loanCode,
            productName: t.productName, productId: t.productId, interestMethod: t.method, purpose: parsed.data.purpose,
            principalAmount: principal, interestRate: t.rate, serviceCharge: t.serviceCharge, totalPayable: t.totalPayable,
            installmentCount: parsed.data.installmentCount, installmentAmount: t.installmentAmount, frequency: t.frequency,
            effectiveRate: t.effectiveRate, disbursedAt: today, ...state,
          })
          .returning();
        await tx.insert(loanInstallments).values(t.rows.map((r) => ({ loanId: row.id, ...r })));
        await recordCashMovements(
          tx,
          { orgId: user.orgId, branchId: member.branchId, entryDate: today, referenceNo: loanCode, user, sourceType: 'loan', sourceId: row.id, journalDescription: `Loan disbursement ${loanCode}` },
          [{ category: 'LOAN_DISBURSEMENT', description: `ঋণ বিতরণ: ${member.fullNameBn} (${member.memberCode})`, amount: principal, memberId: member.id, loanId: row.id }],
        );
        await audit(req, 'loan.disburse', 'loan', row.id, { loanCode, memberId: member.id, principal, method: t.method, rate: t.rate, effectiveRate: t.effectiveRate }, { ex: tx });
        return { row, warnings: t.warnings };
      });
      res.status(201).json({ loan: toLoan(result.row), warnings: result.warnings });
    }),
  );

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
