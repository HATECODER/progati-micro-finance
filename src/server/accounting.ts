import { and, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { Executor } from './db/client.ts';
import { accounts, journalEntries, journalLines, ledgerEntries } from './db/schema.ts';
import { makeId } from './db/util.ts';
import { assertPeriodOpen } from './periods.ts';
import type { AuthUser, LedgerCategory, LedgerDirection } from '../shared/types.ts';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';

/** Standard chart of accounts created for every organization. */
export const CHART_OF_ACCOUNTS = [
  { code: '1010', name: 'Cash in Hand', nameBn: 'নগদ তহবিল', type: 'ASSET' },
  { code: '1200', name: 'Loans Receivable (Principal)', nameBn: 'ঋণ পাওনা (আসল)', type: 'ASSET' },
  { code: '2100', name: "Members' Savings Deposits", nameBn: 'সদস্য সঞ্চয় আমানত', type: 'LIABILITY' },
  { code: '3100', name: 'Capital Fund', nameBn: 'মূলধন তহবিল', type: 'EQUITY' },
  { code: '3200', name: 'Accumulated Surplus', nameBn: 'সঞ্চিত উদ্বৃত্ত', type: 'EQUITY' },
  { code: '4100', name: 'Service Charge Income', nameBn: 'সার্ভিস চার্জ আয়', type: 'INCOME' },
  { code: '4900', name: 'Other Income', nameBn: 'অন্যান্য আয়', type: 'INCOME' },
  { code: '5100', name: 'Operating Expenses', nameBn: 'পরিচালন ব্যয়', type: 'EXPENSE' },
] as const satisfies ReadonlyArray<{ code: string; name: string; nameBn: string; type: AccountType }>;

export type AccountCode = (typeof CHART_OF_ACCOUNTS)[number]['code'];
export const CASH: AccountCode = '1010';

export const accountId = (orgId: string, code: AccountCode) => `${orgId}:${code}`;

/** The non-cash side of each cash-book category. */
export const COUNTER_ACCOUNT: Record<LedgerCategory, AccountCode> = {
  LOAN_DISBURSEMENT: '1200',
  LOAN_REPAYMENT_PRINCIPAL: '1200',
  SERVICE_CHARGE_INCOME: '4100',
  SAVINGS_DEPOSIT: '2100',
  SAVINGS_WITHDRAWAL: '2100',
  OPERATING_EXPENSE: '5100',
  OTHER_INCOME: '4900',
};

export async function createChartOfAccounts(ex: Executor, orgId: string): Promise<void> {
  await ex
    .insert(accounts)
    .values(CHART_OF_ACCOUNTS.map((a) => ({ id: accountId(orgId, a.code), orgId, ...a })))
    .onConflictDoNothing();
}

export interface JournalLineInput {
  code: AccountCode;
  debit?: number;
  credit?: number;
}

export interface JournalInput {
  orgId: string;
  branchId: string;
  entryDate: string;
  referenceNo: string;
  description: string;
  sourceType: string;
  sourceId?: string;
  createdBy: string;
  lines: JournalLineInput[];
  /**
   * A fiscal-year closing entry: dated the (already closed) year end. Only closeFiscalYear sets this; the
   * database accepts it only with a matching fiscal_year_closes row.
   */
  closingEntry?: boolean;
}

/** journal_entries.source_type of fiscal-year closing entries. */
export const YEAR_CLOSE_SOURCE = 'year_close';

/** Post a balanced journal entry. Throws (rolling back the transaction) if it does not balance. */
export async function postJournal(ex: Executor, input: JournalInput): Promise<string> {
  const lines = input.lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
  let dr = 0;
  let cr = 0;
  for (const l of lines) {
    const d = l.debit ?? 0;
    const c = l.credit ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c) || d < 0 || c < 0 || (d > 0 && c > 0)) {
      throw new Error(`Invalid journal line ${JSON.stringify(l)}`);
    }
    dr += d;
    cr += c;
  }
  if (lines.length < 2 || dr !== cr || dr === 0) {
    throw new Error(`Unbalanced journal entry ${input.referenceNo}: debit ${dr} != credit ${cr}`);
  }
  if (!!input.closingEntry !== (input.sourceType === YEAR_CLOSE_SOURCE)) throw new Error('Closing entries must use the year_close source type');
  if (!input.closingEntry) await assertPeriodOpen(ex, input.orgId, input.branchId, input.entryDate);
  const id = makeId('jnl');
  await ex.insert(journalEntries).values({
    id,
    orgId: input.orgId,
    branchId: input.branchId,
    entryDate: input.entryDate,
    referenceNo: input.referenceNo,
    description: input.description,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    createdBy: input.createdBy,
  });
  await ex.insert(journalLines).values(
    lines.map((l) => ({ entryId: id, accountId: accountId(input.orgId, l.code), debit: l.debit ?? 0, credit: l.credit ?? 0 })),
  );
  return id;
}

export interface CashMovement {
  category: LedgerCategory;
  description: string;
  amount: number;
  memberId?: string;
  loanId?: string;
}

const INFLOW_CATEGORIES = new Set<LedgerCategory>(['LOAN_REPAYMENT_PRINCIPAL', 'SERVICE_CHARGE_INCOME', 'SAVINGS_DEPOSIT', 'OTHER_INCOME']);
export const directionOf = (c: LedgerCategory): LedgerDirection => (INFLOW_CATEGORIES.has(c) ? 'INFLOW' : 'OUTFLOW');

/** Journal lines for a set of cash movements (cash on one side, the counter account on the other). */
export function cashJournalLines(movements: Array<Pick<CashMovement, 'category' | 'amount'>>): JournalLineInput[] {
  const lines: JournalLineInput[] = [];
  let cashNet = 0;
  for (const m of movements) {
    if (m.amount <= 0) continue;
    const inflow = directionOf(m.category) === 'INFLOW';
    cashNet += inflow ? m.amount : -m.amount;
    lines.push(inflow ? { code: COUNTER_ACCOUNT[m.category], credit: m.amount } : { code: COUNTER_ACCOUNT[m.category], debit: m.amount });
  }
  if (cashNet !== 0) lines.unshift(cashNet > 0 ? { code: CASH, debit: cashNet } : { code: CASH, credit: -cashNet });
  return lines;
}

/**
 * Record cash movements: writes the cash-book rows shown in the UI and one balanced
 * double-entry journal entry, in the caller's transaction.
 */
export async function recordCashMovements(
  ex: Executor,
  ctx: { orgId: string; branchId: string; entryDate: string; referenceNo: string; user: AuthUser; sourceType: string; sourceId?: string; journalDescription: string },
  movements: CashMovement[],
) {
  const rows = movements
    .filter((m) => m.amount > 0)
    .map((m) => ({
      id: makeId('led'),
      orgId: ctx.orgId,
      branchId: ctx.branchId,
      entryDate: ctx.entryDate,
      referenceNo: ctx.referenceNo,
      direction: directionOf(m.category),
      category: m.category,
      description: m.description,
      amount: m.amount,
      memberId: m.memberId,
      loanId: m.loanId,
      recordedBy: ctx.user.nameBn,
      recordedById: ctx.user.id,
    }));
  if (rows.length === 0) return [];
  // Checked before the cash-book rows are written, so a closed period gives a clear 409, not a database error.
  await assertPeriodOpen(ex, ctx.orgId, ctx.branchId, ctx.entryDate);
  const inserted = await ex.insert(ledgerEntries).values(rows).returning();
  await postJournal(ex, {
    orgId: ctx.orgId,
    branchId: ctx.branchId,
    entryDate: ctx.entryDate,
    referenceNo: ctx.referenceNo,
    description: ctx.journalDescription,
    sourceType: ctx.sourceType,
    sourceId: ctx.sourceId,
    createdBy: ctx.user.id,
    lines: cashJournalLines(rows),
  });
  return inserted;
}

// ---------- Reports ----------

export interface AccountBalance {
  code: string;
  name: string;
  nameBn: string;
  type: AccountType;
  debit: number;
  credit: number;
  /** Natural-side balance: debit-normal for assets/expenses, credit-normal otherwise. */
  balance: number;
}

/** Debit/credit totals per account for the user's scope and date range. */
export async function accountBalances(
  ex: Executor,
  user: AuthUser,
  range: { from?: string; to: string; excludeClosing?: boolean; branchId?: string },
): Promise<AccountBalance[]> {
  const conds = [eq(journalEntries.orgId, user.orgId), lte(journalEntries.entryDate, range.to)];
  if (range.from) conds.push(gte(journalEntries.entryDate, range.from));
  if (range.excludeClosing) conds.push(ne(journalEntries.sourceType, YEAR_CLOSE_SOURCE));
  if (range.branchId) conds.push(eq(journalEntries.branchId, range.branchId));
  if (user.role !== 'ADMIN') conds.push(inArray(journalEntries.branchId, [user.branchId]));

  const sums = await ex
    .select({
      accountId: journalLines.accountId,
      debit: sql<number>`coalesce(sum(${journalLines.debit}), 0)::int`,
      credit: sql<number>`coalesce(sum(${journalLines.credit}), 0)::int`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(...conds))
    .groupBy(journalLines.accountId);
  const byId = new Map(sums.map((s) => [s.accountId, s]));

  const chart = await ex.select().from(accounts).where(eq(accounts.orgId, user.orgId)).orderBy(accounts.code);
  return chart.map((a) => {
    const s = byId.get(a.id) ?? { debit: 0, credit: 0 };
    const debitNormal = a.type === 'ASSET' || a.type === 'EXPENSE';
    return {
      code: a.code,
      name: a.name,
      nameBn: a.nameBn,
      type: a.type,
      debit: Number(s.debit),
      credit: Number(s.credit),
      balance: debitNormal ? Number(s.debit) - Number(s.credit) : Number(s.credit) - Number(s.debit),
    };
  });
}

export async function trialBalance(ex: Executor, user: AuthUser, asOf: string) {
  const rows = (await accountBalances(ex, user, { to: asOf })).map((a) => {
    const net = a.debit - a.credit;
    return { code: a.code, name: a.name, nameBn: a.nameBn, type: a.type, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 };
  });
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { asOf, rows, totalDebit, totalCredit, balanced: totalDebit === totalCredit };
}

export async function incomeStatement(ex: Executor, user: AuthUser, from: string, to: string) {
  // Closing entries are left out: they would zero the very income and expenses this statement reports.
  const all = await accountBalances(ex, user, { from, to, excludeClosing: true });
  const income = all.filter((a) => a.type === 'INCOME');
  const expenses = all.filter((a) => a.type === 'EXPENSE');
  const totalIncome = income.reduce((s, a) => s + a.balance, 0);
  const totalExpenses = expenses.reduce((s, a) => s + a.balance, 0);
  const pick = (a: AccountBalance) => ({ code: a.code, name: a.name, nameBn: a.nameBn, amount: a.balance });
  return { from, to, income: income.map(pick), expenses: expenses.map(pick), totalIncome, totalExpenses, netSurplus: totalIncome - totalExpenses };
}

export async function balanceSheet(ex: Executor, user: AuthUser, asOf: string) {
  const all = await accountBalances(ex, user, { to: asOf });
  const pick = (a: AccountBalance) => ({ code: a.code, name: a.name, nameBn: a.nameBn, amount: a.balance });
  const of = (t: AccountType) => all.filter((a) => a.type === t);
  const sum = (t: AccountType) => of(t).reduce((s, a) => s + a.balance, 0);
  const retainedSurplus = sum('INCOME') - sum('EXPENSE');
  const totalAssets = sum('ASSET');
  const totalLiabilities = sum('LIABILITY');
  const totalEquity = sum('EQUITY') + retainedSurplus;
  return {
    asOf,
    assets: of('ASSET').map(pick),
    liabilities: of('LIABILITY').map(pick),
    equity: [...of('EQUITY').map(pick), { code: 'RS', name: 'Surplus not yet closed', nameBn: 'চলতি উদ্বৃত্ত (বছর বন্ধ হয়নি)', amount: retainedSurplus }],
    totalAssets,
    totalLiabilities,
    totalEquity,
    balanced: totalAssets === totalLiabilities + totalEquity,
  };
}
