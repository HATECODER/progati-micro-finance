import type express from 'express';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { installmentCollections, loanInstallments, loans, members, organizations, savingsTransactions } from '../db/schema.ts';
import { HttpError, makeId, nextCode, scopeWhere } from '../db/util.ts';
import { recordCashMovements } from '../accounting.ts';
import { audit } from '../audit.ts';
import { allocatePayment, deriveLoanState, type ScheduleRow } from '../loans/schedule.ts';
import { notifyMember, smsTemplates } from '../sms/index.ts';
import { can, todayIso } from '../security.ts';
import type { AuthUser } from '../../shared/types.ts';
import { openLoan } from '../db/repo.ts';

/**
 * Collect a loan repayment inside the caller's transaction: locks the loan and its schedule,
 * allocates the payment, updates the loan, writes the receipt, cash book, journal, audit row
 * and SMS receipt. Throws HttpError (rolling back) on invalid input.
 */
export async function collectPayment(tx: Tx, req: express.Request, user: AuthUser, loanId: string, amount: number, note?: string) {
  const [loan] = await tx.select().from(loans).where(and(eq(loans.id, loanId), scopeWhere(user, loans))).for('update');
  if (!loan) throw new HttpError(404, 'Loan not found');
  const outstanding = loan.totalPayable - loan.paidAmount;
  if (loan.status === 'CANCELLED') throw new HttpError(409, `Loan ${loan.loanCode} was cancelled (its disbursement was reversed).`);
  if (loan.status === 'COMPLETED' || outstanding <= 0) throw new HttpError(400, `Loan ${loan.loanCode} is already fully repaid`);
  if (amount > outstanding) throw new HttpError(400, `Amount exceeds outstanding balance of ${loan.loanCode} (${outstanding}).`);

  const today = todayIso();
  const rows: ScheduleRow[] = (
    await tx.select().from(loanInstallments).where(eq(loanInstallments.loanId, loan.id)).orderBy(asc(loanInstallments.installmentNo)).for('update')
  ).map(({ loanId: _l, ...r }) => r);
  const before = new Map(rows.map((r) => [r.installmentNo, `${r.principalPaid}/${r.serviceChargePaid}`]));
  const alloc = allocatePayment(rows, amount, today);
  if (alloc.unallocated !== 0) throw new Error(`Schedule out of sync with loan ${loan.id}`);
  for (const r of rows) {
    if (before.get(r.installmentNo) === `${r.principalPaid}/${r.serviceChargePaid}`) continue;
    await tx
      .update(loanInstallments)
      .set({ principalPaid: r.principalPaid, serviceChargePaid: r.serviceChargePaid, paidAt: r.paidAt })
      .where(and(eq(loanInstallments.loanId, loan.id), eq(loanInstallments.installmentNo, r.installmentNo)));
  }
  const state = deriveLoanState(rows, today);
  const [updated] = await tx
    .update(loans)
    .set({
      paidAmount: state.paidAmount, principalPaid: state.principalPaid, serviceChargePaid: state.serviceChargePaid,
      paidInstallments: state.paidInstallments, nextDueDate: state.nextDueDate, status: state.status,
    })
    .where(eq(loans.id, loan.id))
    .returning();

  const [member] = await tx.select().from(members).where(eq(members.id, loan.memberId));
  const receiptNo = await nextCode(tx, user.orgId, 'RCP');
  const installmentNo = alloc.allocations[0].installmentNo;
  const outstandingAfter = updated.totalPayable - updated.paidAmount;
  const collection = {
    id: makeId('col'), orgId: user.orgId, branchId: loan.branchId, loanId: loan.id, memberId: loan.memberId, installmentNo,
    amount, principalPortion: alloc.principal, serviceChargePortion: alloc.serviceCharge, collectedAt: today,
    collectedBy: user.nameBn, collectedById: user.id, receiptNo, note, outstandingAfter,
  };
  await tx.insert(installmentCollections).values(collection);

  const who = member?.fullNameBn || loan.loanCode;
  const label = alloc.allocations.length > 1 ? `কিস্তি #${installmentNo}–${alloc.allocations.at(-1)!.installmentNo}` : `কিস্তি #${installmentNo}`;
  await recordCashMovements(
    tx,
    { orgId: user.orgId, branchId: loan.branchId, entryDate: today, referenceNo: receiptNo, user, sourceType: 'collection', sourceId: collection.id, journalDescription: `Installment collection ${loan.loanCode}` },
    [
      { category: 'LOAN_REPAYMENT_PRINCIPAL', description: `কিস্তি আসল আদায়: ${who} (${label})`, amount: alloc.principal, memberId: loan.memberId, loanId: loan.id },
      { category: 'SERVICE_CHARGE_INCOME', description: `সার্ভিস চার্জ আয়: ${who} (${label})`, amount: alloc.serviceCharge, memberId: loan.memberId, loanId: loan.id },
    ],
  );
  await notifyMember(tx, loan.memberId, 'RECEIPT', (org) => smsTemplates.collection({ org, amount, receiptNo, outstanding: outstandingAfter }));
  await audit(req, 'loan.collect', 'loan', loan.id, { receiptNo, amount, allocations: alloc.allocations }, { ex: tx });

  const { collectedById: _c, ...publicCollection } = collection;
  return { loan: updated, collection: { ...publicCollection, allocations: alloc.allocations } };
}

/**
 * Post a savings deposit or withdrawal inside the caller's transaction (permission, lien,
 * balance, receipt, cash book, journal, audit, SMS).
 */
export async function postSavings(tx: Tx, req: express.Request, user: AuthUser, memberId: string, type: 'DEPOSIT' | 'WITHDRAWAL', amount: number, note?: string) {
  const isDeposit = type === 'DEPOSIT';
  if (!can(user, isDeposit ? 'savings:deposit' : 'savings:withdraw')) {
    throw new HttpError(403, 'You do not have permission to perform this action.');
  }
  const [member] = await tx.select().from(members).where(and(eq(members.id, memberId), scopeWhere(user, members))).for('update');
  if (!member) throw new HttpError(404, 'Member not found');

  if (!isDeposit) {
    const [org] = await tx.select().from(organizations).where(eq(organizations.id, user.orgId));
    const [{ v: outstanding }] = await tx
      .select({ v: sql<number>`coalesce(sum(${loans.totalPayable} - ${loans.paidAmount}), 0)::int` })
      .from(loans)
      .where(and(eq(loans.memberId, member.id), openLoan()));
    const lien = Math.ceil((Number(outstanding) * (org?.savingsLienRate ?? 0)) / 100);
    const available = Math.max(0, member.savingsBalance - lien);
    if (amount > available) {
      throw new HttpError(
        400,
        lien > 0
          ? `Withdrawal exceeds available balance (${available}); ${lien} is held as lien against outstanding loans.`
          : 'Insufficient savings balance for withdrawal',
      );
    }
  }

  const balanceAfter = member.savingsBalance + (isDeposit ? amount : -amount);
  await tx.update(members).set({ savingsBalance: balanceAfter }).where(eq(members.id, member.id));
  const today = todayIso();
  const receiptNo = await nextCode(tx, user.orgId, isDeposit ? 'SAV' : 'WDL');
  const [row] = await tx
    .insert(savingsTransactions)
    .values({
      id: makeId('sav'), orgId: user.orgId, branchId: member.branchId, memberId: member.id, type, amount, balanceAfter,
      transactedAt: today, recordedBy: user.nameBn, recordedById: user.id, receiptNo, note,
    })
    .returning();
  await recordCashMovements(
    tx,
    { orgId: user.orgId, branchId: member.branchId, entryDate: today, referenceNo: receiptNo, user, sourceType: 'savings', sourceId: row.id, journalDescription: `Savings ${type.toLowerCase()} ${member.memberCode}` },
    [{
      category: isDeposit ? 'SAVINGS_DEPOSIT' : 'SAVINGS_WITHDRAWAL',
      description: `${isDeposit ? 'সঞ্চয় জমা' : 'সঞ্চয় উত্তোলন'}: ${member.fullNameBn} (${member.memberCode})`,
      amount,
      memberId: member.id,
    }],
  );
  await notifyMember(tx, member.id, 'RECEIPT', (org) => smsTemplates.savings({ org, type, amount, receiptNo, balance: balanceAfter }));
  await audit(req, isDeposit ? 'savings.deposit' : 'savings.withdraw', 'member', member.id, { receiptNo, amount }, { ex: tx });
  const { createdSeq: _s, recordedById: _r, ...t } = row;
  return { ...t, note: t.note ?? undefined };
}
