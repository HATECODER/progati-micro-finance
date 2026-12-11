import type express from 'express';
import { and, asc, desc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';
import type { Executor, Tx } from '../db/client.ts';
import { installmentCollections, ledgerEntries, loanInstallments, loans, members, reversals, savingsTransactions, users } from '../db/schema.ts';
import { HttpError, isUniqueViolation, makeId, nextCode } from '../db/util.ts';
import { cashJournalLines, postJournal, type JournalLineInput } from '../accounting.ts';
import { openingJournal } from './openingBalances.ts';
import { assertPeriodOpen } from '../periods.ts';
import { audit } from '../audit.ts';
import { deriveLoanState, unallocatePayment, type ScheduleRow } from '../loans/schedule.ts';
import { notifyMember, smsTemplates } from '../sms/index.ts';
import { inScope, todayIso } from '../security.ts';
import type { AuthUser, ReversalKind, ReversalPreview } from '../../shared/types.ts';

type CollectionRow = typeof installmentCollections.$inferSelect;
type SavingsRow = typeof savingsTransactions.$inferSelect;
type LedgerRow = typeof ledgerEntries.$inferSelect;
type LoanRow = typeof loans.$inferSelect;

interface Target {
  kind: ReversalKind;
  referenceNo: string;
  branchId: string;
  date: string;
  amount: number;
  memberId: string | null;
  loanId: string | null;
  recordedById: string | null;
  recordedBy: string;
  /** The original cash-book rows (one per category) that will be cancelled. */
  cashRows: LedgerRow[];
  collection?: CollectionRow;
  savings?: SavingsRow;
  /** Set for a loan disbursement. */
  disbursedLoan?: LoanRow;
  /**
   * Set for an opening balance brought over from paper records (a loan or savings): there are no cash-book
   * rows, and the reversal mirrors these journal lines instead.
   */
  opening?: JournalLineInput[];
}

const OPENING_DESCRIPTION = 'Opening balance from earlier records (no cash)';

/**
 * Find what a reference number points at, in the user's scope. Throws 404 when it does not exist or is
 * out of scope, and 400 when it is something that can never be reversed (a reversal, a disbursement).
 * Conditions that may change (already reversed, not the latest collection...) are reported by blockersFor.
 */
async function findTarget(tx: Tx, user: AuthUser, referenceNo: string): Promise<Target> {
  const cashRows = await tx
    .select()
    .from(ledgerEntries)
    .where(and(eq(ledgerEntries.orgId, user.orgId), eq(ledgerEntries.referenceNo, referenceNo)))
    .orderBy(asc(ledgerEntries.createdSeq));

  const [collection] = await tx
    .select()
    .from(installmentCollections)
    .where(and(eq(installmentCollections.orgId, user.orgId), eq(installmentCollections.receiptNo, referenceNo)));
  const [savings] = collection
    ? []
    : await tx.select().from(savingsTransactions).where(and(eq(savingsTransactions.orgId, user.orgId), eq(savingsTransactions.receiptNo, referenceNo)));

  if (!collection && !savings && cashRows.length === 0) {
    // A loan brought over from paper: no cash-book rows, only its opening journal entry.
    const [loan] = await tx.select().from(loans).where(and(eq(loans.orgId, user.orgId), eq(loans.loanCode, referenceNo), eq(loans.opening, 1)));
    if (loan && inScope(user, loan)) {
      const j = await openingJournal(tx, user.orgId, referenceNo);
      if (!j) throw new HttpError(409, 'This loan has no matching opening entry and cannot be reversed automatically.');
      const [by] = await tx.select({ name: users.nameBn }).from(users).where(eq(users.id, j.createdBy));
      return {
        kind: 'LOAN_DISBURSEMENT', referenceNo, branchId: loan.branchId, date: loan.disbursedAt, amount: j.amount, memberId: loan.memberId,
        loanId: loan.id, recordedById: j.createdBy, recordedBy: by?.name ?? '', cashRows: [], disbursedLoan: loan, opening: j.lines,
      };
    }
  }
  const source = collection ?? savings ?? cashRows[0];
  if (!source || !inScope(user, source)) throw new HttpError(404, 'No entry with this reference number.');
  if (source.reversalId || cashRows.some((r) => r.reversalId)) {
    throw new HttpError(400, 'This is itself a reversal and cannot be reversed. Post a new transaction instead.');
  }
  if (savings?.opening) {
    const j = await openingJournal(tx, user.orgId, referenceNo);
    if (!j) throw new HttpError(409, 'This savings balance has no matching opening entry and cannot be reversed automatically.');
    return {
      kind: 'SAVINGS', referenceNo, branchId: savings.branchId, date: savings.transactedAt, amount: savings.amount, memberId: savings.memberId,
      loanId: null, recordedById: savings.recordedById, recordedBy: savings.recordedBy, cashRows: [], savings, opening: j.lines,
    };
  }
  if (cashRows.length === 0) throw new HttpError(409, 'This entry has no cash-book rows and cannot be reversed automatically.');

  if (collection) {
    return {
      kind: 'LOAN_COLLECTION', referenceNo, branchId: collection.branchId, date: collection.collectedAt, amount: collection.amount,
      memberId: collection.memberId, loanId: collection.loanId, recordedById: collection.collectedById, recordedBy: collection.collectedBy,
      cashRows, collection,
    };
  }
  if (savings) {
    return {
      kind: 'SAVINGS', referenceNo, branchId: savings.branchId, date: savings.transactedAt, amount: savings.amount,
      memberId: savings.memberId, loanId: null, recordedById: savings.recordedById, recordedBy: savings.recordedBy, cashRows, savings,
    };
  }
  const categories = new Set(cashRows.map((r) => r.category));
  if (categories.has('LOAN_DISBURSEMENT')) {
    const [loan] = await tx.select().from(loans).where(and(eq(loans.orgId, user.orgId), eq(loans.loanCode, referenceNo)));
    if (!loan || categories.size !== 1 || cashRows.some((r) => r.loanId !== loan.id)) {
      throw new HttpError(409, 'This disbursement has no matching loan record and cannot be reversed automatically.');
    }
    const first = cashRows[0];
    return {
      kind: 'LOAN_DISBURSEMENT', referenceNo, branchId: loan.branchId, date: loan.disbursedAt, amount: cashRows.reduce((s, r) => s + r.amount, 0),
      memberId: loan.memberId, loanId: loan.id, recordedById: first.recordedById, recordedBy: first.recordedBy, cashRows, disbursedLoan: loan,
    };
  }
  if ([...categories].some((c) => c !== 'OPERATING_EXPENSE' && c !== 'OTHER_INCOME')) {
    throw new HttpError(409, 'This entry has no matching receipt record and cannot be reversed automatically.');
  }
  const first = cashRows[0];
  return {
    kind: 'LEDGER_ENTRY', referenceNo, branchId: first.branchId, date: first.entryDate, amount: cashRows.reduce((s, r) => s + r.amount, 0),
    memberId: null, loanId: null, recordedById: first.recordedById, recordedBy: first.recordedBy, cashRows,
  };
}

/** The latest collection on a loan that has not been reversed. */
async function latestOpenCollection(tx: Tx, orgId: string, loanId: string) {
  const reversed = tx.select({ ref: reversals.originalReference }).from(reversals).where(eq(reversals.orgId, orgId));
  const [latest] = await tx
    .select()
    .from(installmentCollections)
    .where(and(eq(installmentCollections.loanId, loanId), isNull(installmentCollections.reversalId), notInArray(installmentCollections.receiptNo, reversed)))
    .orderBy(desc(installmentCollections.createdSeq))
    .limit(1);
  return latest;
}

/** Reasons this user cannot reverse the target now (empty = allowed). */
async function blockersFor(tx: Tx, user: AuthUser, t: Target): Promise<string[]> {
  const blockers: string[] = [];
  const [done] = await tx
    .select({ ref: reversals.reversalReference })
    .from(reversals)
    .where(and(eq(reversals.orgId, user.orgId), eq(reversals.originalReference, t.referenceNo)));
  if (done) blockers.push(`Already reversed by ${done.ref}.`);
  if (t.recordedById && t.recordedById === user.id) {
    blockers.push('You recorded this entry; another manager or admin must reverse it.');
  }
  if (t.collection) {
    const latest = await latestOpenCollection(tx, user.orgId, t.collection.loanId);
    if (!done && latest && latest.id !== t.collection.id) {
      blockers.push(`Only the latest collection on this loan can be reversed. Reverse ${latest.receiptNo} first.`);
    }
  }
  if (t.disbursedLoan && !done) {
    // Only a loan nothing has been repaid on can be cancelled; reversed collections count as never made.
    const open = await latestOpenCollection(tx, user.orgId, t.disbursedLoan.id);
    // A loan brought over from paper starts with its earlier repayments; only collections made in Progoti block it.
    if (open || (!t.opening && t.disbursedLoan.paidAmount !== 0)) {
      blockers.push(`Repayments have been collected on this loan${open ? ` (latest ${open.receiptNo})` : ''}. Reverse every collection first, newest first.`);
    }
    if (!t.opening && t.amount !== t.disbursedLoan.principalAmount) {
      blockers.push('The cash book does not match the loan principal, so it cannot be reversed automatically. Contact an administrator.');
    }
  }
  if (t.savings?.type === 'DEPOSIT') {
    const [m] = await tx.select({ balance: members.savingsBalance }).from(members).where(eq(members.id, t.savings.memberId));
    if (m && m.balance < t.savings.amount) {
      blockers.push(`The member's savings (${m.balance}) are now below this deposit (${t.savings.amount}).`);
    }
  }
  return blockers;
}

export async function previewReversal(tx: Tx, user: AuthUser, referenceNo: string): Promise<ReversalPreview> {
  const t = await findTarget(tx, user, referenceNo);
  const [member] = t.memberId ? await tx.select({ name: members.fullNameBn }).from(members).where(eq(members.id, t.memberId)) : [];
  return {
    kind: t.kind, referenceNo, date: t.date, amount: t.amount,
    description: t.opening ? OPENING_DESCRIPTION : t.cashRows.map((r) => r.description).join(' · '),
    recordedBy: t.recordedBy, memberName: member?.name ?? null, blockers: await blockersFor(tx, user, t),
  };
}

/**
 * Reverse a posted entry inside the caller's transaction. Writes negative rows to the source table and
 * the cash book, a mirror-image journal entry, an audit row and (for member transactions) an SMS.
 */
export async function reverseEntry(tx: Tx, req: express.Request, user: AuthUser, referenceNo: string, reason: string) {
  // Lock the rows a reversal changes, in a fixed order (loan before member) to avoid deadlocks.
  const probe = await findTarget(tx, user, referenceNo);
  if (probe.loanId) await tx.select({ id: loans.id }).from(loans).where(eq(loans.id, probe.loanId)).for('update');
  if (probe.memberId) await tx.select({ id: members.id }).from(members).where(eq(members.id, probe.memberId)).for('update');
  const t = await findTarget(tx, user, referenceNo); // re-read under the locks
  const blockers = await blockersFor(tx, user, t);
  if (blockers.length) throw new HttpError(blockers[0].startsWith('You recorded') ? 403 : 409, blockers.join(' '));

  const today = todayIso();
  const reversalReference = await nextCode(tx, user.orgId, 'REV');
  const reversalId = makeId('rev');
  try {
    // Savepoint: a concurrent reversal of the same entry fails on the unique index without aborting the caller.
    await tx.transaction(async (sp) => {
      await sp.insert(reversals).values({
        id: reversalId, orgId: user.orgId, branchId: t.branchId, kind: t.kind, originalReference: referenceNo, reversalReference,
        amount: t.amount, reason, memberId: t.memberId, loanId: t.loanId, originalDate: t.date,
        originalRecordedById: t.recordedById, originalRecordedBy: t.recordedBy, reversedById: user.id, reversedByName: user.name,
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'This entry has already been reversed.');
    throw err;
  }

  const note = `Reversal of ${referenceNo}: ${reason}`;
  let outstandingAfter: number | undefined;
  let balanceAfter: number | undefined;

  if (t.collection) {
    const c = t.collection;
    const rows: ScheduleRow[] = (
      await tx.select().from(loanInstallments).where(eq(loanInstallments.loanId, c.loanId)).orderBy(asc(loanInstallments.installmentNo)).for('update')
    ).map(({ loanId: _l, ...r }) => r);
    const before = new Map(rows.map((r) => [r.installmentNo, `${r.principalPaid}/${r.serviceChargePaid}/${r.paidAt}`]));
    const undo = unallocatePayment(rows, c.amount);
    // The undo must take back exactly the principal and service charge this receipt posted.
    if (undo.unallocated !== 0 || undo.principal !== c.principalPortion || undo.serviceCharge !== c.serviceChargePortion) {
      throw new HttpError(409, 'The loan schedule does not match this receipt, so it cannot be reversed automatically. Contact an administrator.');
    }
    for (const r of rows) {
      if (before.get(r.installmentNo) === `${r.principalPaid}/${r.serviceChargePaid}/${r.paidAt}`) continue;
      await tx
        .update(loanInstallments)
        .set({ principalPaid: r.principalPaid, serviceChargePaid: r.serviceChargePaid, paidAt: r.paidAt })
        .where(and(eq(loanInstallments.loanId, c.loanId), eq(loanInstallments.installmentNo, r.installmentNo)));
    }
    const state = deriveLoanState(rows, today);
    const [loan] = await tx
      .update(loans)
      .set({
        paidAmount: state.paidAmount, principalPaid: state.principalPaid, serviceChargePaid: state.serviceChargePaid,
        paidInstallments: state.paidInstallments, nextDueDate: state.nextDueDate, status: state.status,
      })
      .where(eq(loans.id, c.loanId))
      .returning();
    outstandingAfter = loan.totalPayable - loan.paidAmount;
    await tx.insert(installmentCollections).values({
      id: makeId('col'), orgId: c.orgId, branchId: c.branchId, loanId: c.loanId, memberId: c.memberId, installmentNo: c.installmentNo,
      amount: -c.amount, principalPortion: -c.principalPortion, serviceChargePortion: -c.serviceChargePortion, collectedAt: today,
      collectedBy: user.nameBn, collectedById: user.id, receiptNo: reversalReference, note, outstandingAfter, reversalId,
    });
  }

  if (t.savings) {
    const s = t.savings;
    const [m] = await tx.select({ balance: members.savingsBalance }).from(members).where(eq(members.id, s.memberId));
    balanceAfter = m.balance + (s.type === 'DEPOSIT' ? -s.amount : s.amount);
    await tx.update(members).set({ savingsBalance: balanceAfter }).where(eq(members.id, s.memberId));
    await tx.insert(savingsTransactions).values({
      id: makeId('sav'), orgId: s.orgId, branchId: s.branchId, memberId: s.memberId, type: s.type, amount: -s.amount, balanceAfter,
      transactedAt: today, recordedBy: user.nameBn, recordedById: user.id, receiptNo: reversalReference, note, reversalId, opening: s.opening,
    });
  }

  if (t.disbursedLoan && t.opening) {
    // A loan brought over from paper: its earlier repayments go with it (nothing was collected in Progoti).
    await tx.update(loanInstallments).set({ principalPaid: 0, serviceChargePaid: 0, paidAt: null }).where(eq(loanInstallments.loanId, t.disbursedLoan.id));
    await tx
      .update(loans)
      .set({ status: 'CANCELLED', paidAmount: 0, principalPaid: 0, serviceChargePaid: 0, paidInstallments: 0 })
      .where(eq(loans.id, t.disbursedLoan.id));
    outstandingAfter = 0;
  } else if (t.disbursedLoan) {
    // The loan stays on record, cancelled: it drops out of the portfolio, PAR, collection sheets and reminders.
    const [loan] = await tx
      .update(loans)
      .set({ status: 'CANCELLED' })
      .where(and(eq(loans.id, t.disbursedLoan.id), eq(loans.paidAmount, 0)))
      .returning();
    if (!loan) throw new HttpError(409, 'Repayments have been collected on this loan. Reverse them first.');
    outstandingAfter = 0;
  }

  // Cash book: the same categories with negative amounts, so every total nets to zero.
  await assertPeriodOpen(tx, user.orgId, t.branchId, today);
  if (t.cashRows.length) await tx.insert(ledgerEntries).values(
    t.cashRows.map((r) => ({
      id: makeId('led'), orgId: r.orgId, branchId: r.branchId, entryDate: today, referenceNo: reversalReference, direction: r.direction,
      category: r.category, description: `বাতিল (${referenceNo}): ${r.description}`, amount: -r.amount, memberId: r.memberId,
      loanId: r.loanId, recordedBy: user.nameBn, recordedById: user.id, reversalId,
    })),
  );
  // Journal: the original entry's lines with debit and credit swapped.
  const mirror = (t.opening ?? cashJournalLines(t.cashRows)).map((l) => ({ code: l.code, debit: l.credit, credit: l.debit }));
  await postJournal(tx, {
    orgId: user.orgId, branchId: t.branchId, entryDate: today, referenceNo: reversalReference, description: note,
    sourceType: 'reversal', sourceId: reversalId, createdBy: user.id, lines: mirror,
  });

  if (t.opening) {
    // An opening balance moved no money: nothing to tell the member.
  } else if (t.memberId && t.kind === 'LOAN_DISBURSEMENT') {
    await notifyMember(tx, t.memberId, 'RECEIPT', (org) => smsTemplates.loanCancelled({ org, amount: t.amount, loanCode: referenceNo, reversalNo: reversalReference }));
  } else if (t.memberId && t.kind !== 'LEDGER_ENTRY') {
    await notifyMember(tx, t.memberId, 'RECEIPT', (org) => smsTemplates.reversal({ org, amount: t.amount, receiptNo: referenceNo, reversalNo: reversalReference }));
  }
  await audit(req, 'txn.reverse', 'reversal', reversalId, {
    kind: t.kind, originalReference: referenceNo, reversalReference, amount: t.amount, reason, originalRecordedBy: t.recordedById,
  }, { ex: tx });

  const [row] = await tx.select().from(reversals).where(eq(reversals.id, reversalId));
  return { reversal: presentReversal(row), outstandingAfter, balanceAfter };
}

export function presentReversal(r: typeof reversals.$inferSelect) {
  const { createdSeq: _s, orgId: _o, reversedById: _r, originalRecordedById: _ob, reversedAt, ...rest } = r;
  return { ...rest, reversedAt: reversedAt.toISOString() };
}

/**
 * For list views: which of these references were reversed (and by what), and which of these rows are
 * themselves reversals (and of what).
 */
export async function reversalLinks(ex: Executor, orgId: string, references: string[], reversalIds: string[]) {
  const reversedBy = new Map<string, string>();
  const reversalOf = new Map<string, string>();
  const conds = [];
  if (references.length) conds.push(inArray(reversals.originalReference, [...new Set(references)]));
  if (reversalIds.length) conds.push(inArray(reversals.id, [...new Set(reversalIds)]));
  if (conds.length === 0) return { reversedBy, reversalOf };
  const rows = await ex
    .select({ id: reversals.id, original: reversals.originalReference, reference: reversals.reversalReference })
    .from(reversals)
    .where(and(eq(reversals.orgId, orgId), or(...conds)));
  for (const r of rows) {
    reversedBy.set(r.original, r.reference);
    reversalOf.set(r.id, r.original);
  }
  return { reversedBy, reversalOf };
}
