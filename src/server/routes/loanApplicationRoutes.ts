import express from 'express';
import { and, desc, eq, ne, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb, type Executor, type Tx } from '../db/client.ts';
import { loanApplications, loanInstallments, loans, members, organizations } from '../db/schema.ts';
import { openLoan, toLoan } from '../db/repo.ts';
import { ah, HttpError, isUniqueViolation, makeId, nextSeq, scopeWhere } from '../db/util.ts';
import { recordCashMovements } from '../accounting.ts';
import { audit } from '../audit.ts';
import { deriveLoanState } from '../loans/schedule.ts';
import { loanTermsSchema, resolveTerms, type LoanTermsInput } from '../loans/terms.ts';
import { requireIdempotency } from '../middleware/idempotency.ts';
import { can, requirePermission, todayIso } from '../security.ts';
import type { AuthUser, LoanApplication, LoanApplicationStatus } from '../../shared/types.ts';

/** An approval lapses after this many days; the application must then be cancelled and made again. */
export const APPROVAL_VALID_DAYS = 30;

const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'DISBURSED'] as const;

const applySchema = loanTermsSchema
  .extend({
    memberId: z.string().min(1).max(64),
    purpose: z.string().trim().min(2).max(200),
  })
  .strict();

const approveSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();
const rejectSchema = z.object({ note: z.string().trim().min(3, 'Give a reason for rejecting.').max(500) }).strict();
const cancelSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

type AppRow = typeof loanApplications.$inferSelect;
type MemberRow = typeof members.$inferSelect;

function approvalExpiry(row: AppRow): Date | null {
  if (row.status !== 'APPROVED' || !row.decidedAt) return null;
  return new Date(row.decidedAt.getTime() + APPROVAL_VALID_DAYS * 24 * 60 * 60 * 1000);
}

function present(row: AppRow, member: Pick<MemberRow, 'memberCode' | 'fullName' | 'fullNameBn'>): LoanApplication {
  return {
    id: row.id,
    branchId: row.branchId,
    samityId: row.samityId,
    memberId: row.memberId,
    memberCode: member.memberCode,
    memberName: member.fullName,
    memberNameBn: member.fullNameBn,
    applicationNo: row.applicationNo,
    status: row.status,
    productId: row.productId,
    productName: row.productName,
    interestMethod: row.interestMethod,
    interestRate: row.interestRate,
    frequency: row.frequency,
    principalAmount: row.principalAmount,
    installmentCount: row.installmentCount,
    purpose: row.purpose,
    serviceCharge: row.serviceCharge,
    totalPayable: row.totalPayable,
    installmentAmount: row.installmentAmount,
    effectiveRate: row.effectiveRate,
    appliedById: row.appliedById,
    appliedByName: row.appliedByName,
    appliedAt: row.appliedAt.toISOString(),
    decidedByName: row.decidedByName,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    disbursedAt: row.disbursedAt?.toISOString() ?? null,
    loanId: row.loanId,
    approvalExpiresAt: approvalExpiry(row)?.toISOString() ?? null,
  };
}

/**
 * The member's loan exposure if this application were approved: its principal, plus principal still owed
 * on open loans, plus other approved applications not yet disbursed. Measuring the member, not the single
 * loan, stops a large loan being split into smaller ones a manager could approve.
 */
async function approvalCheck(ex: Executor, app: AppRow) {
  const [owed] = await ex
    .select({ v: sql<number>`coalesce(sum(${loans.principalAmount} - ${loans.principalPaid}), 0)::int` })
    .from(loans)
    .where(and(eq(loans.memberId, app.memberId), openLoan()));
  const [approved] = await ex
    .select({ v: sql<number>`coalesce(sum(${loanApplications.principalAmount}), 0)::int` })
    .from(loanApplications)
    .where(and(eq(loanApplications.memberId, app.memberId), eq(loanApplications.status, 'APPROVED'), ne(loanApplications.id, app.id)));
  const [org] = await ex.select({ limit: organizations.managerApprovalLimit }).from(organizations).where(eq(organizations.id, app.orgId));
  const exposure = app.principalAmount + Number(owed.v) + Number(approved.v);
  const limit = org?.limit ?? 0;
  return { exposure, limit, requiresAdmin: exposure > limit };
}

/** Lock one application in the user's scope, with its member. Out-of-scope ids are reported as not found. */
async function lockApplication(tx: Tx, user: AuthUser, id: string): Promise<{ app: AppRow; member: MemberRow }> {
  const [app] = await tx
    .select()
    .from(loanApplications)
    .where(and(eq(loanApplications.id, id), scopeWhere(user, loanApplications)))
    .for('update');
  if (!app) throw new HttpError(404, 'Loan application not found');
  const [member] = await tx.select().from(members).where(eq(members.id, app.memberId)).for('update');
  return { app, member };
}

function requireStatus(app: AppRow, ...allowed: LoanApplicationStatus[]) {
  if (!allowed.includes(app.status)) {
    throw new HttpError(409, `This application is already ${app.status.toLowerCase()}.`);
  }
}

/** The terms as they were applied for, re-expressed as input to resolveTerms. */
function snapshotTerms(app: AppRow): LoanTermsInput {
  return app.productId
    ? { productId: app.productId, principalAmount: app.principalAmount, installmentCount: app.installmentCount }
    : {
        productName: app.productName,
        interestMethod: app.interestMethod,
        interestRate: app.interestRate,
        frequency: app.frequency,
        principalAmount: app.principalAmount,
        installmentCount: app.installmentCount,
      };
}

/**
 * Re-check the snapshot against today's products. If the product was deactivated or its rate, method,
 * frequency or limits changed, what was approved is no longer what would be disbursed: refuse.
 */
async function recheckTerms(tx: Tx, user: AuthUser, app: AppRow) {
  let t: Awaited<ReturnType<typeof resolveTerms>>;
  try {
    t = await resolveTerms(tx, user, snapshotTerms(app));
  } catch (err) {
    if (err instanceof HttpError) {
      throw new HttpError(409, `The loan terms are no longer valid (${err.message}). Cancel this application and apply again.`);
    }
    throw err;
  }
  if (t.method !== app.interestMethod || t.rate !== app.interestRate || t.frequency !== app.frequency) {
    throw new HttpError(409, 'The loan product changed after this application was made. Cancel it and apply again.');
  }
  return t;
}

function requireActiveMember(member: MemberRow | undefined) {
  if (!member || member.status !== 'ACTIVE') throw new HttpError(409, 'The member is not ACTIVE; this application cannot proceed.');
}

export function createLoanApplicationRouter() {
  const router = express.Router();

  router.get(
    '/loan-applications',
    ah(async (req, res) => {
      const user = req.authUser!;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
        res.status(400).json({ error: 'Invalid status filter' });
        return;
      }
      const where: SQL[] = [scopeWhere(user, loanApplications)];
      if (status) where.push(eq(loanApplications.status, status as LoanApplicationStatus));
      if (typeof req.query.memberId === 'string') where.push(eq(loanApplications.memberId, req.query.memberId));
      const rows = await getDb()
        .select({ app: loanApplications, member: { memberCode: members.memberCode, fullName: members.fullName, fullNameBn: members.fullNameBn } })
        .from(loanApplications)
        .innerJoin(members, eq(loanApplications.memberId, members.id))
        .where(and(...where))
        .orderBy(desc(loanApplications.createdSeq))
        .limit(500);
      const db = getDb();
      const applications: LoanApplication[] = [];
      for (const r of rows) {
        const a = present(r.app, r.member);
        if (r.app.status === 'PENDING') {
          const check = await approvalCheck(db, r.app);
          a.exposure = check.exposure;
          a.requiresAdminApproval = check.requiresAdmin;
        }
        applications.push(a);
      }
      res.json({ applications });
    }),
  );

  router.post(
    '/loan-applications',
    requirePermission('loan:apply'),
    ah(async (req, res) => {
      const parsed = applySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid loan application', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const { memberId, purpose, ...terms } = parsed.data;
      try {
        const result = await getDb().transaction(async (tx) => {
          const [member] = await tx.select().from(members).where(and(eq(members.id, memberId), scopeWhere(user, members))).for('update');
          if (!member) throw new HttpError(404, 'Member not found');
          if (member.status !== 'ACTIVE') throw new HttpError(400, 'Only ACTIVE members can apply for a loan.');
          const t = await resolveTerms(tx, user, terms);
          const applicationNo = `LA-${new Date().getFullYear()}-${String(await nextSeq(tx, user.orgId, 'LA')).padStart(4, '0')}`;
          const [row] = await tx
            .insert(loanApplications)
            .values({
              id: makeId('lap'), orgId: user.orgId, branchId: member.branchId, samityId: member.samityId, memberId: member.id,
              applicationNo, status: 'PENDING', productId: t.productId ?? null, productName: t.productName, interestMethod: t.method,
              interestRate: t.rate, frequency: t.frequency, principalAmount: terms.principalAmount, installmentCount: terms.installmentCount,
              purpose, serviceCharge: t.serviceCharge, totalPayable: t.totalPayable, installmentAmount: t.installmentAmount,
              effectiveRate: t.effectiveRate, appliedById: user.id, appliedByName: user.name,
            })
            .returning();
          await audit(req, 'loan_application.create', 'loan_application', row.id, {
            applicationNo, memberId: member.id, principal: row.principalAmount, method: row.interestMethod, rate: row.interestRate, effectiveRate: row.effectiveRate,
          }, { ex: tx });
          return { application: present(row, member), warnings: t.warnings };
        });
        res.status(201).json(result);
      } catch (err) {
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: 'This member already has an open loan application. Decide or cancel it first.' });
          return;
        }
        throw err;
      }
    }),
  );

  router.post(
    '/loan-applications/:id/approve',
    requirePermission('loan:approve'),
    ah(async (req, res) => {
      const parsed = approveSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid approval', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const result = await getDb().transaction(async (tx) => {
        const { app, member } = await lockApplication(tx, user, req.params.id);
        requireStatus(app, 'PENDING');
        if (app.appliedById === user.id) {
          throw new HttpError(403, 'You cannot approve an application you made. Another manager or admin must approve it.');
        }
        requireActiveMember(member);
        const t = await recheckTerms(tx, user, app);
        // The member row is locked (lockApplication), so two approvals for one member cannot both pass this.
        const limitCheck = await approvalCheck(tx, app);
        if (limitCheck.requiresAdmin && user.role !== 'ADMIN') {
          throw new HttpError(
            403,
            `The member's loan exposure would be ${limitCheck.exposure}, above the manager approval limit of ${limitCheck.limit}. An admin must approve this application.`,
          );
        }
        const [row] = await tx
          .update(loanApplications)
          .set({ status: 'APPROVED', decidedById: user.id, decidedByName: user.name, decidedAt: new Date(), decisionNote: parsed.data.note ?? null })
          .where(eq(loanApplications.id, app.id))
          .returning();
        await audit(req, 'loan_application.approve', 'loan_application', app.id, {
          applicationNo: app.applicationNo, principal: app.principalAmount, exposure: limitCheck.exposure, approvalLimit: limitCheck.limit, note: parsed.data.note,
        }, { ex: tx });
        return { application: present(row, member), warnings: t.warnings };
      });
      res.json(result);
    }),
  );

  router.post(
    '/loan-applications/:id/reject',
    requirePermission('loan:approve'),
    ah(async (req, res) => {
      const parsed = rejectSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Give a reason for rejecting (at least 3 characters).', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const application = await getDb().transaction(async (tx) => {
        const { app, member } = await lockApplication(tx, user, req.params.id);
        requireStatus(app, 'PENDING');
        if (app.appliedById === user.id) throw new HttpError(403, 'You cannot decide on your own application. Cancel it instead.');
        const [row] = await tx
          .update(loanApplications)
          .set({ status: 'REJECTED', decidedById: user.id, decidedByName: user.name, decidedAt: new Date(), decisionNote: parsed.data.note })
          .where(eq(loanApplications.id, app.id))
          .returning();
        await audit(req, 'loan_application.reject', 'loan_application', app.id, { applicationNo: app.applicationNo, note: parsed.data.note }, { ex: tx });
        return present(row, member);
      });
      res.json({ application });
    }),
  );

  router.post(
    '/loan-applications/:id/cancel',
    ah(async (req, res) => {
      const parsed = cancelSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid request', details: parsed.error.flatten() });
        return;
      }
      const user = req.authUser!;
      const application = await getDb().transaction(async (tx) => {
        const { app, member } = await lockApplication(tx, user, req.params.id);
        // The applicant may withdraw their own application; an approver may cancel any in their scope.
        if (app.appliedById !== user.id && !can(user, 'loan:approve')) {
          throw new HttpError(403, 'Only the applicant or an approver can cancel this application.');
        }
        requireStatus(app, 'PENDING', 'APPROVED');
        const [row] = await tx
          .update(loanApplications)
          .set({ status: 'CANCELLED', cancelledById: user.id, cancelledAt: new Date(), decisionNote: parsed.data.note ?? app.decisionNote })
          .where(eq(loanApplications.id, app.id))
          .returning();
        await audit(req, 'loan_application.cancel', 'loan_application', app.id, { applicationNo: app.applicationNo, previousStatus: app.status, note: parsed.data.note }, { ex: tx });
        return present(row, member);
      });
      res.json({ application });
    }),
  );

  router.post(
    '/loan-applications/:id/disburse',
    requirePermission('loan:disburse'),
    requireIdempotency,
    ah(async (req, res) => {
      if (req.body && Object.keys(req.body).length > 0) {
        // Everything comes from the approved application; nothing can be changed at disbursement.
        res.status(400).json({ error: 'Disbursement takes no parameters: the approved terms are used as they are.' });
        return;
      }
      const user = req.authUser!;
      const result = await getDb().transaction(async (tx) => {
        const { app, member } = await lockApplication(tx, user, req.params.id);
        requireStatus(app, 'APPROVED');
        const expiry = approvalExpiry(app);
        if (expiry && expiry.getTime() < Date.now()) {
          throw new HttpError(409, `The approval expired after ${APPROVAL_VALID_DAYS} days. Cancel this application and apply again.`);
        }
        requireActiveMember(member);
        // The schedule starts from today, so it is rebuilt here; the amounts must match what was approved.
        const t = await recheckTerms(tx, user, app);
        const today = todayIso();
        const loanCode = `LN-${new Date().getFullYear()}-${String(await nextSeq(tx, user.orgId, 'LN')).padStart(4, '0')}`;
        const [row] = await tx
          .insert(loans)
          .values({
            id: makeId('loan'), orgId: app.orgId, branchId: member.branchId, samityId: member.samityId, memberId: member.id, loanCode,
            productName: t.productName, productId: t.productId, interestMethod: t.method, purpose: app.purpose,
            principalAmount: app.principalAmount, interestRate: t.rate, serviceCharge: t.serviceCharge, totalPayable: t.totalPayable,
            installmentCount: app.installmentCount, installmentAmount: t.installmentAmount, frequency: t.frequency,
            effectiveRate: t.effectiveRate, disbursedAt: today, ...deriveLoanState(t.rows, today),
          })
          .returning();
        await tx.insert(loanInstallments).values(t.rows.map((r) => ({ loanId: row.id, ...r })));
        await recordCashMovements(
          tx,
          { orgId: app.orgId, branchId: member.branchId, entryDate: today, referenceNo: loanCode, user, sourceType: 'loan', sourceId: row.id, journalDescription: `Loan disbursement ${loanCode} (${app.applicationNo})` },
          [{ category: 'LOAN_DISBURSEMENT', description: `ঋণ বিতরণ: ${member.fullNameBn} (${member.memberCode})`, amount: app.principalAmount, memberId: member.id, loanId: row.id }],
        );
        const [updated] = await tx
          .update(loanApplications)
          .set({ status: 'DISBURSED', disbursedById: user.id, disbursedAt: new Date(), loanId: row.id })
          .where(eq(loanApplications.id, app.id))
          .returning();
        await audit(req, 'loan.disburse', 'loan', row.id, {
          loanCode, applicationNo: app.applicationNo, memberId: member.id, principal: app.principalAmount,
          method: t.method, rate: t.rate, effectiveRate: t.effectiveRate, appliedBy: app.appliedById, approvedBy: app.decidedById,
        }, { ex: tx });
        return { loan: toLoan(row), application: present(updated, member), warnings: t.warnings };
      });
      res.status(201).json(result);
    }),
  );

  return router;
}

