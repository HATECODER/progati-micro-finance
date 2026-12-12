/**
 * Opening balances: what a branch moving from paper already has on the day it starts using Progoti.
 *
 * - A member's savings brought over from the paper register.
 * - A loan disbursed on paper and still being repaid.
 *
 * No cash changes hands today, so neither touches the cash book (the day-close cash count stays right).
 * Each posts one journal entry against the Capital Fund, the same account the branch's opening cash uses:
 *   savings:  Dr 3100 Capital Fund       / Cr 2100 Members' Savings
 *   loan:     Dr 1200 Loans Receivable   / Cr 3100 Capital Fund   (the principal still owed)
 * Service charge stays on the cash basis used everywhere else: it becomes income when it is collected.
 * Both can be cancelled through the normal reversal screen, which mirrors this journal entry.
 */
import type express from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { accounts, branches, journalEntries, journalLines, loanInstallments, loans, members, savingsTransactions } from '../db/schema.ts';
import { HttpError, makeId, nextCode, nextSeq } from '../db/util.ts';
import { postJournal, type AccountCode, type JournalLineInput } from '../accounting.ts';
import { audit } from '../audit.ts';
import { allocatePayment, deriveLoanState } from '../loans/schedule.ts';
import { resolveTerms, type LoanTermsInput } from '../loans/terms.ts';
import { todayIso } from '../security.ts';
import { toLoan } from '../db/repo.ts';
import type { AuthUser } from '../../shared/types.ts';

/** journal_entries.source_type of opening-balance entries. */
export const OPENING_SOURCE = 'opening';

type MemberRow = typeof members.$inferSelect;

/** Opening balances may only be entered while the branch's paper-records entry is open (see branches.paperEntryOpen). */
export async function assertPaperEntryOpen(tx: Tx, branchId: string) {
  const [branch] = await tx.select({ open: branches.paperEntryOpen }).from(branches).where(eq(branches.id, branchId));
  if (!branch || branch.open !== 1) {
    throw new HttpError(409, 'Entry from paper records is closed for this branch. An admin can reopen it on the Organization page.');
  }
}

/** Savings the member already had on paper. The caller has just created (or locked) the member row. */
export async function postOpeningSavings(tx: Tx, user: AuthUser, member: MemberRow, amount: number) {
  await assertPaperEntryOpen(tx, member.branchId);
  const today = todayIso();
  const receiptNo = await nextCode(tx, user.orgId, 'OPN');
  const [row] = await tx
    .insert(savingsTransactions)
    .values({
      id: makeId('sav'), orgId: user.orgId, branchId: member.branchId, memberId: member.id, type: 'DEPOSIT', amount,
      balanceAfter: member.savingsBalance + amount, transactedAt: today, recordedBy: user.nameBn, recordedById: user.id, receiptNo,
      note: 'আগের রেকর্ড থেকে আনা সঞ্চয় স্থিতি (Opening balance from earlier records)', opening: 1,
    })
    .returning();
  await tx.update(members).set({ savingsBalance: row.balanceAfter }).where(eq(members.id, member.id));
  await postJournal(tx, {
    orgId: user.orgId, branchId: member.branchId, entryDate: today, referenceNo: receiptNo,
    description: `Opening savings balance ${member.memberCode}`, sourceType: OPENING_SOURCE, sourceId: member.id, createdBy: user.id,
    lines: [{ code: '3100', debit: amount }, { code: '2100', credit: amount }],
  });
  return row;
}

export interface ExistingLoanInput extends LoanTermsInput {
  memberId: string;
  purpose: string;
  /** When the loan was disbursed on paper (before today). */
  disbursedAt: string;
  /** Everything the member has repaid on it so far (principal and service charge together). */
  amountRepaid: number;
}

/** A loan disbursed on paper that is still being repaid. */
export async function importExistingLoan(tx: Tx, req: express.Request, user: AuthUser, input: ExistingLoanInput) {
  const today = todayIso();
  if (input.disbursedAt >= today) {
    throw new HttpError(400, 'The disbursement date must be before today. A loan paid out today is a new loan: use a loan application.');
  }
  const [member] = await tx.select().from(members).where(and(eq(members.id, input.memberId), eq(members.orgId, user.orgId))).for('update');
  if (!member || (user.role !== 'ADMIN' && member.branchId !== user.branchId)) throw new HttpError(404, 'Member not found');
  if (member.status !== 'ACTIVE') throw new HttpError(409, 'The member is not ACTIVE.');
  await assertPaperEntryOpen(tx, member.branchId);

  const t = await resolveTerms(tx, user, input, input.disbursedAt);
  if (input.amountRepaid >= t.totalPayable) {
    throw new HttpError(400, `The amount repaid (${input.amountRepaid}) must be less than the total payable (${t.totalPayable}). Fully repaid loans need not be entered.`);
  }
  const rows = t.rows.map((r) => ({ ...r }));
  const allocation = allocatePayment(rows, input.amountRepaid, today);
  // The dates of past payments are not known: leave paidAt empty rather than invent one.
  for (const r of rows) r.paidAt = null;
  const state = deriveLoanState(rows, today);
  const principalOwed = input.principalAmount - allocation.principal;

  const loanCode = `LN-${new Date().getFullYear()}-${String(await nextSeq(tx, user.orgId, 'LN')).padStart(4, '0')}`;
  const [row] = await tx
    .insert(loans)
    .values({
      id: makeId('loan'), orgId: user.orgId, branchId: member.branchId, samityId: member.samityId, memberId: member.id, loanCode,
      productName: t.productName, productId: t.productId, interestMethod: t.method, purpose: input.purpose,
      principalAmount: input.principalAmount, interestRate: t.rate, serviceCharge: t.serviceCharge, totalPayable: t.totalPayable,
      installmentCount: input.installmentCount, installmentAmount: t.installmentAmount, frequency: t.frequency,
      effectiveRate: t.effectiveRate, disbursedAt: input.disbursedAt, opening: 1,
      paidAmount: state.paidAmount, principalPaid: state.principalPaid, serviceChargePaid: state.serviceChargePaid,
      paidInstallments: state.paidInstallments, nextDueDate: state.nextDueDate, status: state.status,
    })
    .returning();
  await tx.insert(loanInstallments).values(rows.map((r) => ({ loanId: row.id, ...r })));
  await postJournal(tx, {
    orgId: user.orgId, branchId: member.branchId, entryDate: today, referenceNo: loanCode,
    description: `Opening loan balance ${loanCode} (${member.memberCode}), disbursed ${input.disbursedAt}`,
    sourceType: OPENING_SOURCE, sourceId: row.id, createdBy: user.id,
    lines: [{ code: '1200', debit: principalOwed }, { code: '3100', credit: principalOwed }],
  });
  await audit(req, 'loan.import', 'loan', row.id, {
    loanCode, memberId: member.id, principal: input.principalAmount, rate: t.rate, installments: input.installmentCount, frequency: t.frequency,
    disbursedAt: input.disbursedAt, amountRepaid: input.amountRepaid, principalOwed,
  }, { ex: tx });
  return { loan: toLoan(row), arrears: state.arrears, warnings: t.warnings };
}

/**
 * The journal lines of an opening entry, for the reversal that cancels it. Returns null when the
 * reference is not an opening entry.
 */
export async function openingJournal(tx: Tx, orgId: string, referenceNo: string) {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.orgId, orgId), eq(journalEntries.referenceNo, referenceNo), eq(journalEntries.sourceType, OPENING_SOURCE)));
  if (!entry) return null;
  const lines = await tx
    .select({ debit: journalLines.debit, credit: journalLines.credit, code: accounts.code })
    .from(journalLines)
    .innerJoin(accounts, eq(journalLines.accountId, accounts.id))
    .where(inArray(journalLines.entryId, [entry.id]));
  return {
    createdBy: entry.createdBy,
    branchId: entry.branchId,
    lines: lines.map((l): JournalLineInput => ({ code: l.code as AccountCode, debit: l.debit, credit: l.credit })),
    amount: lines.reduce((s, l) => s + l.debit, 0),
  };
}
