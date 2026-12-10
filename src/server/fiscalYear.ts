import { desc, eq } from 'drizzle-orm';
import type { Executor } from './db/client.ts';
import { branches, fiscalYearCloses, organizations } from './db/schema.ts';
import { accountBalances, type AccountCode, type JournalLineInput } from './accounting.ts';
import { latestMonthClose } from './periods.ts';
import { todayIso } from './security.ts';
import type { AuthUser, FiscalYearPreview, FiscalYearSnapshot } from '../shared/types.ts';

/** The account a fiscal year's surplus (or deficit) is carried into. */
export const SURPLUS_ACCOUNT: AccountCode = '3200';

const pad = (n: number) => String(n).padStart(2, '0');

/** The fiscal year that ends in `endYear`, for a year starting in `startMonth` (1–12). */
export function fiscalYear(startMonth: number, endYear: number) {
  if (startMonth === 1) return { label: String(endYear), startDate: `${endYear}-01-01`, endDate: `${endYear}-12-31` };
  const startDate = `${endYear - 1}-${pad(startMonth)}-01`;
  const end = new Date(Date.UTC(endYear, startMonth - 1, 0)); // the day before the next year starts
  return { label: `${endYear - 1}-${String(endYear).slice(2)}`, startDate, endDate: end.toISOString().slice(0, 10) };
}

/** The calendar year in which the fiscal year containing `date` ends. */
export function fiscalEndYearOf(startMonth: number, date: string): number {
  const [y, m] = date.split('-').map(Number);
  return startMonth === 1 || m < startMonth ? y : y + 1;
}

export async function fiscalStartMonth(ex: Executor, orgId: string): Promise<number> {
  const [org] = await ex.select({ m: organizations.fiscalYearStartMonth }).from(organizations).where(eq(organizations.id, orgId));
  return org?.m ?? 7;
}

export async function latestYearClose(ex: Executor, orgId: string) {
  const [row] = await ex.select().from(fiscalYearCloses).where(eq(fiscalYearCloses.orgId, orgId)).orderBy(desc(fiscalYearCloses.endDate)).limit(1);
  return row;
}

/**
 * Closing lines for one branch: every income and expense balance through the year end (earlier years
 * are already zero once closed) moves to Accumulated Surplus. Balanced by construction.
 */
async function closingLines(ex: Executor, user: AuthUser, branchId: string, endDate: string) {
  const all = await accountBalances(ex, user, { to: endDate, branchId });
  const lines: JournalLineInput[] = [];
  let income = 0;
  let expenses = 0;
  for (const a of all) {
    if (a.balance === 0) continue;
    const code = a.code as AccountCode;
    if (a.type === 'INCOME') {
      income += a.balance;
      lines.push(a.balance > 0 ? { code, debit: a.balance } : { code, credit: -a.balance });
    } else if (a.type === 'EXPENSE') {
      expenses += a.balance;
      lines.push(a.balance > 0 ? { code, credit: a.balance } : { code, debit: -a.balance });
    }
  }
  const surplus = income - expenses;
  if (surplus > 0) lines.push({ code: SURPLUS_ACCOUNT, credit: surplus });
  if (surplus < 0) lines.push({ code: SURPLUS_ACCOUNT, debit: -surplus });
  return { lines, income, expenses, surplus };
}

/** Everything that decides a fiscal-year close, for the preview and the close itself. */
export async function fiscalYearFacts(ex: Executor, user: AuthUser, endYear: number): Promise<FiscalYearPreview & { journals: Array<{ branchId: string; lines: JournalLineInput[] }> }> {
  const startMonth = await fiscalStartMonth(ex, user.orgId);
  const fy = fiscalYear(startMonth, endYear);
  const blockers: string[] = [];
  if (fy.endDate >= todayIso()) blockers.push(`Fiscal year ${fy.label} ends on ${fy.endDate}; it has not ended yet.`);

  const prev = await latestYearClose(ex, user.orgId);
  if (prev && prev.endDate >= fy.endDate) blockers.push(`Fiscal year ${prev.label} is already closed; ${fy.label} is not after it.`);
  else if (prev) {
    const next = fiscalYear(startMonth, fiscalEndYearOf(startMonth, prev.endDate) + 1);
    if (next.endDate !== fy.endDate) blockers.push(`Close ${next.label} first: fiscal years close in order.`);
  }
  const month = await latestMonthClose(ex, user.orgId);
  if (!month || month.endDate < fy.endDate) {
    blockers.push(`Close every month through ${fy.endDate.slice(0, 7)} first (months closed through ${month?.month ?? 'none'}).`);
  }

  const orgBranches = await ex.select({ id: branches.id }).from(branches).where(eq(branches.orgId, user.orgId)).orderBy(branches.id);
  const snapshot: FiscalYearSnapshot = { branches: [], totalIncome: 0, totalExpenses: 0, surplus: 0 };
  const journals: Array<{ branchId: string; lines: JournalLineInput[] }> = [];
  for (const b of orgBranches) {
    const c = await closingLines(ex, user, b.id, fy.endDate);
    snapshot.branches.push({ branchId: b.id, income: c.income, expenses: c.expenses, surplus: c.surplus });
    snapshot.totalIncome += c.income;
    snapshot.totalExpenses += c.expenses;
    snapshot.surplus += c.surplus;
    if (c.lines.length >= 2) journals.push({ branchId: b.id, lines: c.lines });
  }
  return { endYear, ...fy, blockers, snapshot, journals };
}
